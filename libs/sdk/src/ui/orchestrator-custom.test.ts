import { describe, it, expect, onTestFinished, vi } from "vitest";
import { CustomStreamOrchestrator } from "./orchestrator-custom.js";
import { queueTask } from "./utils.js";
import type { AnyStreamCustomOptions } from "./types.js";
import type { Message } from "../types.messages.js";

type TestState = {
  messages: Array<{ id?: string; content: string; type: string }>;
  count?: number;
};

async function* createMockStream<T>(events: T[]): AsyncGenerator<T> {
  for (const event of events) {
    yield event;
  }
}

function createMockTransport(events: unknown[] = []) {
  return {
    stream: vi.fn().mockImplementation(async () => createMockStream(events)),
  };
}

/** Each run streams its events once `open()` releases it, oldest first. */
function gatedTransport(...runs: unknown[][]) {
  const opens: Array<() => void> = [];
  const transport = {
    stream: vi.fn().mockImplementation(async () => {
      const events = runs.shift() ?? [];
      const gate = new Promise<void>((resolve) => opens.push(resolve));
      return (async function* () {
        await gate;
        yield* events;
      })();
    }),
  };
  return { transport, open: () => opens.shift()?.() };
}

const human = (id: string, content: string) => ({ id, type: "human", content });

const sentThreads = (transport: { stream: ReturnType<typeof vi.fn> }) =>
  transport.stream.mock.calls.map(
    ([payload]) => payload.config.configurable.thread_id
  );

function createOptions(
  overrides?: Partial<AnyStreamCustomOptions<TestState>>
): AnyStreamCustomOptions<TestState> {
  return {
    transport: createMockTransport(),
    ...overrides,
  } as AnyStreamCustomOptions<TestState>;
}

describe("CustomStreamOrchestrator", () => {
  describe("construction", () => {
    it("initialises with default state", () => {
      const orch = new CustomStreamOrchestrator<TestState>(createOptions());

      expect(orch.isLoading).toBe(false);
      expect(orch.values).toEqual({});
      expect(orch.streamValues).toBeNull();
      expect(orch.error).toBeUndefined();
      expect(orch.branch).toBe("");
      expect(orch.messages).toEqual([]);
      expect(orch.toolCalls).toEqual([]);
      expect(orch.interrupts).toEqual([]);
      expect(orch.interrupt).toBeUndefined();

      orch.dispose();
    });

    it("shows initialValues until a run streams", () => {
      const initial: TestState = {
        messages: [{ id: "1", content: "hi", type: "human" }],
      };
      const orch = new CustomStreamOrchestrator<TestState>(
        createOptions({ initialValues: initial })
      );

      expect(orch.values).toEqual(initial);
      expect(orch.messages).toHaveLength(1);

      orch.dispose();
    });

    it("accepts a custom threadId", () => {
      const orch = new CustomStreamOrchestrator<TestState>(
        createOptions({ threadId: "t-42" })
      );

      // threadId is internal, but syncThreadId with same value is a no-op
      const listener = vi.fn();
      orch.subscribe(listener);
      orch.syncThreadId("t-42");
      expect(listener).not.toHaveBeenCalled();

      orch.dispose();
    });

    it("reconstructs subagents from initialValues when filterSubagentMessages is set", () => {
      const initial: TestState = {
        messages: [
          { id: "m1", content: "hello", type: "human" },
          { id: "m2", content: "response", type: "ai" },
        ],
      };
      const orch = new CustomStreamOrchestrator<TestState>(
        createOptions({
          initialValues: initial,
          filterSubagentMessages: true,
        })
      );

      expect(orch.subagents.size).toBe(0);

      orch.dispose();
    });
  });

  describe("subscription", () => {
    it("notifies listeners on branch change", () => {
      const orch = new CustomStreamOrchestrator<TestState>(createOptions());
      const listener = vi.fn();

      orch.subscribe(listener);
      orch.setBranch("b1");

      expect(listener).toHaveBeenCalled();

      orch.dispose();
    });

    it("unsubscribe stops notifications", () => {
      const orch = new CustomStreamOrchestrator<TestState>(createOptions());
      const listener = vi.fn();

      const unsub = orch.subscribe(listener);
      listener.mockClear();

      unsub();
      orch.setBranch("b2");

      expect(listener).not.toHaveBeenCalled();

      orch.dispose();
    });

    it("getSnapshot increments on state changes", () => {
      const orch = new CustomStreamOrchestrator<TestState>(createOptions());

      const v0 = orch.getSnapshot();
      orch.setBranch("b1");
      const v1 = orch.getSnapshot();

      expect(v1).toBeGreaterThan(v0);

      orch.dispose();
    });

    it("does not notify after dispose", () => {
      const orch = new CustomStreamOrchestrator<TestState>(createOptions());
      const listener = vi.fn();
      orch.subscribe(listener);
      listener.mockClear();

      orch.dispose();
      orch.setBranch("after-dispose");

      expect(listener).not.toHaveBeenCalled();
    });
  });

  describe("syncThreadId", () => {
    it("clears stream and notifies on change", () => {
      const orch = new CustomStreamOrchestrator<TestState>(
        createOptions({ threadId: "t1" })
      );
      const listener = vi.fn();
      orch.subscribe(listener);

      const clearSpy = vi.spyOn(orch.stream, "clear");

      orch.syncThreadId("t2");

      expect(clearSpy).toHaveBeenCalled();
      expect(listener).toHaveBeenCalled();

      orch.dispose();
    });

    it("is a no-op when threadId unchanged", () => {
      const orch = new CustomStreamOrchestrator<TestState>(
        createOptions({ threadId: "t1" })
      );
      const listener = vi.fn();
      orch.subscribe(listener);

      orch.syncThreadId("t1");

      expect(listener).not.toHaveBeenCalled();

      orch.dispose();
    });
  });

  describe("branch management", () => {
    it("setBranch updates branch", () => {
      const orch = new CustomStreamOrchestrator<TestState>(createOptions());

      orch.setBranch("feature-1");

      expect(orch.branch).toBe("feature-1");

      orch.dispose();
    });
  });

  describe("switchThread", () => {
    it("updates threadId and clears stream", () => {
      const orch = new CustomStreamOrchestrator<TestState>(
        createOptions({ threadId: "t1" })
      );

      const clearSpy = vi.spyOn(orch.stream, "clear");

      orch.switchThread("t2");

      expect(clearSpy).toHaveBeenCalled();

      orch.dispose();
    });

    it("switchThread to same value is a no-op", () => {
      const orch = new CustomStreamOrchestrator<TestState>(
        createOptions({ threadId: "t1" })
      );
      const listener = vi.fn();
      orch.subscribe(listener);

      orch.switchThread("t1");

      expect(listener).not.toHaveBeenCalled();

      orch.dispose();
    });

    it("switchThread to null clears", () => {
      const orch = new CustomStreamOrchestrator<TestState>(
        createOptions({ threadId: "t1" })
      );
      const listener = vi.fn();
      orch.subscribe(listener);

      orch.switchThread(null);

      expect(listener).toHaveBeenCalled();

      orch.dispose();
    });
  });

  describe("stop", () => {
    it("calls stream.stop", () => {
      const orch = new CustomStreamOrchestrator<TestState>(createOptions());

      const stopSpy = vi
        .spyOn(orch.stream, "stop")
        .mockResolvedValue(undefined);

      orch.stop();

      expect(stopSpy).toHaveBeenCalled();

      orch.dispose();
    });
  });

  describe("submit", () => {
    it("scopes tool results to the message instance shown by a custom stream", async () => {
      const messages: Message[] = [
        {
          type: "ai",
          content: "",
          tool_calls: [{ id: "one", name: "search", args: {} }],
        },
        { type: "tool", tool_call_id: "one", content: "found" },
        { type: "ai", content: "Done" },
      ];
      const transport = createMockTransport([
        { event: "values", data: { messages } },
      ]);
      const orch = new CustomStreamOrchestrator<TestState>(
        createOptions({ transport })
      );
      onTestFinished(() => orch.dispose());

      await orch.submit(null);

      const [first, , final] = orch.messages;
      expect(orch.getToolCalls(first as Message).map((tc) => tc.id)).toEqual([
        "one",
      ]);
      expect(orch.getToolCalls(final as Message)).toEqual([]);
    });

    it("calls transport.stream with correct params", async () => {
      const transport = createMockTransport([
        {
          event: "values",
          data: { messages: [{ id: "1", content: "hi", type: "ai" }] },
        },
      ]);
      const onThreadId = vi.fn();

      const orch = new CustomStreamOrchestrator<TestState>(
        createOptions({ transport, onThreadId, threadId: null })
      );

      await orch.submit({
        messages: [{ id: "1", content: "hello", type: "human" }],
      });

      expect(transport.stream).toHaveBeenCalled();
      expect(onThreadId).toHaveBeenCalled();

      orch.dispose();
    });

    it("starts over a message that a new run sends again", async () => {
      const transport = createMockTransport([
        {
          event: "messages",
          data: [{ id: "c", type: "tool", content: "c", tool_call_id: "c" }, {}],
        },
      ]);
      const orch = new CustomStreamOrchestrator<TestState>(
        createOptions({ transport, threadId: "t1" })
      );

      await orch.submit(null);
      await orch.submit(null);

      expect(orch.messages.map((message) => message.content)).toEqual(["c"]);
      orch.dispose();
    });

    it("reuses existing threadId", async () => {
      const transport = createMockTransport([
        { event: "values", data: { messages: [] } },
      ]);
      const onThreadId = vi.fn();

      const orch = new CustomStreamOrchestrator<TestState>(
        createOptions({ transport, onThreadId, threadId: "existing-thread" })
      );

      await orch.submit({ messages: [] });

      expect(onThreadId).not.toHaveBeenCalled();
      const call = transport.stream.mock.calls[0][0];
      expect(call.config.configurable.thread_id).toBe("existing-thread");

      orch.dispose();
    });

    it("calls onFinish with thread state on success", async () => {
      const transport = createMockTransport([
        {
          event: "values",
          data: { messages: [{ id: "1", content: "done", type: "ai" }] },
        },
      ]);
      const onFinish = vi.fn();

      const orch = new CustomStreamOrchestrator<TestState>(
        createOptions({
          transport,
          onFinish,
          threadId: "t1",
        })
      );

      await orch.submit({ messages: [] });

      expect(onFinish).toHaveBeenCalled();
      const threadState = onFinish.mock.calls[0][0];
      expect(threadState.checkpoint.thread_id).toBe("t1");

      orch.dispose();
    });

    it("calls onError when transport throws", async () => {
      const transport = {
        stream: vi.fn().mockRejectedValue(new Error("network fail")),
      };
      const onError = vi.fn();

      const orch = new CustomStreamOrchestrator<TestState>(
        createOptions({
          transport,
          onError,
          threadId: "t1",
        })
      );

      await orch.submit({ messages: [] });

      expect(onError).toHaveBeenCalled();
      expect(onError.mock.calls[0][0].message).toBe("network fail");

      orch.dispose();
    });

    it("applies optimisticValues", async () => {
      const transport = createMockTransport([]);
      const orch = new CustomStreamOrchestrator<TestState>(
        createOptions({
          transport,
          threadId: "t1",
          initialValues: { messages: [] },
        })
      );

      const setStreamValuesSpy = vi.spyOn(orch.stream, "setStreamValues");

      await orch.submit(null, {
        optimisticValues: { count: 42 },
      });

      expect(setStreamValuesSpy).toHaveBeenCalled();

      orch.dispose();
    });

    it("stays on the thread its first submit created", async () => {
      const transport = createMockTransport();
      const orch = new CustomStreamOrchestrator<TestState>(
        createOptions({ transport })
      );

      await orch.submit({ messages: [] });
      await orch.submit({ messages: [] });

      const [first, second] = sentThreads(transport);
      expect(second).toBe(first);
      expect(orch.threadId).toBe(first);

      orch.dispose();
    });

    it("sends a submit made during a new chat's first run to that chat's thread", async () => {
      const { transport, open } = gatedTransport();
      const orch = new CustomStreamOrchestrator<TestState>(
        createOptions({ transport })
      );

      const first = orch.submit({ messages: [] });
      const second = orch.submit({ messages: [] });
      await vi.waitFor(() => expect(transport.stream).toHaveBeenCalledTimes(1));
      open();
      await vi.waitFor(() => expect(transport.stream).toHaveBeenCalledTimes(2));
      open();
      await Promise.all([first, second]);

      const [a, b] = sentThreads(transport);
      expect(b).toBe(a);

      orch.dispose();
    });

    it("drops a submit waiting behind a run when the thread switches", async () => {
      const { transport, open } = gatedTransport();
      const orch = new CustomStreamOrchestrator<TestState>(
        createOptions({ transport, threadId: "t1" })
      );

      const first = orch.submit({ messages: [] });
      void orch.submit({ messages: [] });
      await vi.waitFor(() => expect(transport.stream).toHaveBeenCalledTimes(1));
      orch.switchThread("t2");
      const loading: boolean[] = [];
      orch.subscribe(() => loading.push(orch.isLoading));
      open();
      await first;
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(transport.stream).toHaveBeenCalledTimes(1);
      expect(loading).not.toContain(true);

      orch.dispose();
    });

    it("drops a submit waiting behind a run when the run is stopped", async () => {
      const { transport, open } = gatedTransport();
      const orch = new CustomStreamOrchestrator<TestState>(
        createOptions({ transport, threadId: "t1" })
      );

      const first = orch.submit({ messages: [] });
      void orch.submit({ messages: [] });
      await vi.waitFor(() => expect(transport.stream).toHaveBeenCalledTimes(1));
      await orch.stop();
      open();
      await first;
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(transport.stream).toHaveBeenCalledTimes(1);

      orch.dispose();
    });

    it("lists a submit made during a run until its turn, and drops it when cancelled", async () => {
      const { transport, open } = gatedTransport();
      const orch = new CustomStreamOrchestrator<TestState>(
        createOptions({ transport, threadId: "t1" })
      );
      const first = orch.submit({ messages: [human("h1", "one")] });
      await vi.waitFor(() => expect(transport.stream).toHaveBeenCalledTimes(1));

      void orch.submit({ messages: [human("h2", "two")] });
      expect(orch.queueEntries.map((entry) => entry.values)).toEqual([
        { messages: [human("h2", "two")] },
      ]);

      expect(await orch.cancelQueueItem(orch.queueEntries[0].id)).toBe(true);
      open();
      await first;
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(orch.queueEntries).toEqual([]);
      expect(transport.stream).toHaveBeenCalledTimes(1);

      orch.dispose();
    });

    it("starts a switched thread empty, without the first thread's initialValues", () => {
      const orch = new CustomStreamOrchestrator<TestState>(
        createOptions({
          threadId: "t1",
          initialValues: { messages: [human("h0", "earlier")] },
        })
      );

      orch.switchThread("t2");

      expect(orch.messages).toEqual([]);

      orch.dispose();
    });

    it("keeps the messages shown and adds its input at once", async () => {
      const { transport, open } = gatedTransport([
        { event: "values", data: { messages: [human("h1", "hi")] } },
      ]);
      const orch = new CustomStreamOrchestrator<TestState>(
        createOptions({ transport, threadId: "t1" })
      );
      const done = orch.submit({ messages: [human("h1", "hi")] });
      await vi.waitFor(() => expect(transport.stream).toHaveBeenCalledTimes(1));
      open();
      await done;

      void orch.submit({ messages: [human("h2", "again")] });
      await vi.waitFor(() => expect(transport.stream).toHaveBeenCalledTimes(2));

      expect(orch.messages.map((message) => message.id)).toEqual(["h1", "h2"]);

      open();
      orch.dispose();
    });

    it("leaves a run in flight as shown until a submit waiting behind it starts", async () => {
      const { transport, open } = gatedTransport();
      const orch = new CustomStreamOrchestrator<TestState>(
        createOptions({ transport, threadId: "t1" })
      );
      const first = orch.submit({ messages: [human("h1", "one")] });
      await vi.waitFor(() => expect(transport.stream).toHaveBeenCalledTimes(1));

      const second = orch.submit({ messages: [human("h2", "two")] });
      expect(orch.messages.map((message) => message.id)).toEqual(["h1"]);

      open();
      await vi.waitFor(() => expect(transport.stream).toHaveBeenCalledTimes(2));
      expect(orch.messages.map((message) => message.id)).toEqual(["h1", "h2"]);

      open();
      await Promise.all([first, second]);
      orch.dispose();
    });

    it("with optimistic false, sends the input as passed and shows it when the server does", async () => {
      const { transport, open } = gatedTransport();
      const orch = new CustomStreamOrchestrator<TestState>(
        createOptions({ transport, threadId: "t1", optimistic: false })
      );
      const input = { messages: [{ type: "human", content: "hi" }] };
      const done = orch.submit(input);
      await vi.waitFor(() => expect(transport.stream).toHaveBeenCalledTimes(1));

      expect(transport.stream.mock.calls[0][0].input).toBe(input);
      expect(orch.messages).toEqual([]);

      open();
      await done;
      orch.dispose();
    });

    it("sends the input's messages with the ids they're shown with", async () => {
      const { transport, open } = gatedTransport();
      const orch = new CustomStreamOrchestrator<TestState>(
        createOptions({ transport, threadId: "t1" })
      );
      const done = orch.submit({ messages: [{ type: "human", content: "hi" }] });
      await vi.waitFor(() => expect(transport.stream).toHaveBeenCalledTimes(1));

      const [sent] = transport.stream.mock.calls[0][0].input.messages;
      expect(sent.id).toEqual(expect.any(String));
      expect(orch.messages[0].id).toBe(sent.id);

      open();
      await done;
      orch.dispose();
    });

    it("names the last message shown before a run with input as newTurnAfter, and nothing for a resume", async () => {
      const { transport, open } = gatedTransport();
      const orch = new CustomStreamOrchestrator<TestState>(
        createOptions({
          transport,
          threadId: "t1",
          initialValues: { messages: [human("h1", "hi")] },
        })
      );

      const first = orch.submit({ messages: [human("h2", "again")] });
      await vi.waitFor(() => expect(transport.stream).toHaveBeenCalledTimes(1));
      expect(orch.newTurnAfter).toBe("h1");
      open();
      await first;
      expect(orch.newTurnAfter).toBeUndefined();

      const resume = orch.submit(
        { messages: [] },
        { command: { resume: "yes" } }
      );
      await vi.waitFor(() => expect(transport.stream).toHaveBeenCalledTimes(2));
      expect(orch.newTurnAfter).toBeUndefined();
      open();
      await resume;
      orch.dispose();
    });

    /** Its first run pauses on a headless tool and stays open until `close()`. */
    function pausingTransport() {
      let close!: () => void;
      const closed = new Promise<void>((resolve) => {
        close = resolve;
      });
      const transport = {
        stream: vi
          .fn()
          .mockImplementation(async ({ signal }: { signal: AbortSignal }) => {
            if (transport.stream.mock.calls.length > 1) {
              return createMockStream([]);
            }
            return (async function* () {
              yield {
                event: "values",
                data: {
                  messages: [],
                  __interrupt__: [
                    {
                      id: "i1",
                      value: {
                        type: "tool",
                        toolCall: { id: "call-1", name: "get_weather", args: {} },
                      },
                    },
                  ],
                },
              };
              await new Promise<void>((resolve, reject) => {
                void closed.then(resolve);
                signal.addEventListener("abort", () =>
                  reject(
                    Object.assign(new Error("aborted"), { name: "AbortError" })
                  )
                );
              });
            })();
          }),
      };
      return { transport, close };
    }
    const weather = [
      { tool: { name: "get_weather" }, execute: async () => "sunny" },
    ];

    it("runsHeadlessTools and isLoading are never both false while the resume waits behind the run still open", async () => {
      const { transport, close } = pausingTransport();
      const orch = new CustomStreamOrchestrator<TestState>(
        createOptions({ transport, threadId: "t1", tools: weather })
      );
      const answerable: boolean[] = [];
      orch.subscribe(() =>
        answerable.push(orch.isLoading || orch.runsHeadlessTools)
      );

      void orch.submit({ messages: [human("h1", "weather?")] });
      await vi.waitFor(() => expect(orch.queueEntries).toHaveLength(1));
      close();
      await vi.waitFor(() => expect(transport.stream).toHaveBeenCalledTimes(2));
      await vi.waitFor(() => expect(orch.isLoading).toBe(false));

      expect(
        answerable.slice(0, answerable.lastIndexOf(true) + 1)
      ).not.toContain(false);
      orch.dispose();
    });

    it("runsHeadlessTools holds while a submit queued ahead of the resume runs", async () => {
      let answer!: (result: string) => void;
      const { transport, close } = pausingTransport();
      const orch = new CustomStreamOrchestrator<TestState>(
        createOptions({
          transport,
          threadId: "t1",
          tools: [
            {
              tool: { name: "get_weather" },
              execute: () =>
                new Promise<string>((resolve) => {
                  answer = resolve;
                }),
            },
          ],
        })
      );
      void orch.submit({ messages: [human("h1", "weather?")] });
      await vi.waitFor(() => expect(answer).toBeDefined());
      void orch.submit({ messages: [human("h2", "also")] });
      answer("sunny");
      await vi.waitFor(() => expect(orch.queueEntries).toHaveLength(2));
      const answerable: boolean[] = [];
      orch.subscribe(() =>
        answerable.push(orch.isLoading || orch.runsHeadlessTools)
      );

      close();
      await vi.waitFor(() => expect(transport.stream).toHaveBeenCalledTimes(3));
      await vi.waitFor(() => expect(orch.isLoading).toBe(false));

      expect(transport.stream.mock.calls[2][0].command).toBeDefined();
      expect(
        answerable.slice(0, answerable.lastIndexOf(true) + 1)
      ).not.toContain(false);
      orch.dispose();
    });

    it("runsHeadlessTools turns false when a stop drops the resume waiting behind the run", async () => {
      const { transport } = pausingTransport();
      const orch = new CustomStreamOrchestrator<TestState>(
        createOptions({ transport, threadId: "t1", tools: weather })
      );
      void orch.submit({ messages: [human("h1", "weather?")] });
      await vi.waitFor(() => expect(orch.queueEntries).toHaveLength(1));

      await orch.stop();
      await vi.waitFor(() => expect(orch.isLoading).toBe(false));

      await vi.waitFor(() => expect(orch.runsHeadlessTools).toBe(false));
      expect(transport.stream).toHaveBeenCalledTimes(1);
      orch.dispose();
    });

    it("runsHeadlessTools holds while the page runs a headless tool, until the run resuming it starts", async () => {
      let answer!: (result: string) => void;
      const { transport, open } = gatedTransport([
        {
          event: "values",
          data: {
            messages: [],
            __interrupt__: [
              {
                id: "i1",
                value: {
                  type: "tool",
                  toolCall: { id: "call-1", name: "get_weather", args: {} },
                },
              },
            ],
          },
        },
      ]);
      const orch = new CustomStreamOrchestrator<TestState>(
        createOptions({
          transport,
          threadId: "t1",
          tools: [
            {
              tool: { name: "get_weather" },
              execute: () =>
                new Promise<string>((resolve) => {
                  answer = resolve;
                }),
            },
          ],
        })
      );
      void orch.submit({ messages: [human("h1", "weather?")] });
      await vi.waitFor(() => expect(transport.stream).toHaveBeenCalledTimes(1));
      open();
      await vi.waitFor(() => expect(answer).toBeDefined());
      await vi.waitFor(() => expect(orch.isLoading).toBe(false));
      const answerable: boolean[] = [];
      orch.subscribe(() =>
        answerable.push(orch.isLoading || orch.runsHeadlessTools)
      );

      expect(orch.runsHeadlessTools).toBe(true);
      answer("sunny");
      await vi.waitFor(() => expect(transport.stream).toHaveBeenCalledTimes(2));

      expect(orch.runsHeadlessTools).toBe(false);
      expect(orch.isLoading).toBe(true);
      expect(answerable).not.toContain(false);
      open();
      orch.dispose();
    });

    it("drops a headless tool result that lands after a switch to another thread", async () => {
      let answer!: (result: string) => void;
      const { transport, open } = gatedTransport([
        {
          event: "values",
          data: {
            messages: [],
            __interrupt__: [
              {
                id: "i1",
                value: {
                  type: "tool",
                  toolCall: { id: "call-1", name: "get_weather", args: {} },
                },
              },
            ],
          },
        },
      ]);
      const orch = new CustomStreamOrchestrator<TestState>(
        createOptions({
          transport,
          threadId: "t1",
          tools: [
            {
              tool: { name: "get_weather" },
              execute: () =>
                new Promise<string>((resolve) => {
                  answer = resolve;
                }),
            },
          ],
        })
      );
      void orch.submit({ messages: [human("h1", "weather?")] });
      await vi.waitFor(() => expect(transport.stream).toHaveBeenCalledTimes(1));
      open();
      await vi.waitFor(() => expect(answer).toBeDefined());
      await vi.waitFor(() => expect(orch.isLoading).toBe(false));

      orch.switchThread("t2");
      answer("sunny");
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(
        sentThreads(transport),
        "the result resumed the thread the page switched to"
      ).toEqual(["t1"]);
      orch.switchThread("t1");
      expect(
        orch.runsHeadlessTools,
        "the dropped result still counts as a headless tool running on its thread"
      ).toBe(false);
      orch.dispose();
    });
  });

  describe("respond", () => {
    const interrupted = {
      event: "values",
      data: { messages: [], __interrupt__: [{ id: "i1", value: "approve?" }] },
    };

    it("resumes the newest interrupt, hidden until its run ends", async () => {
      const { transport, open } = gatedTransport(
        [interrupted],
        [{ event: "values", data: { messages: [] } }]
      );
      const orch = new CustomStreamOrchestrator<TestState>(
        createOptions({ transport, threadId: "t1" })
      );
      const asked = orch.submit({ messages: [] });
      await vi.waitFor(() => expect(transport.stream).toHaveBeenCalledTimes(1));
      open();
      await asked;
      expect(orch.interrupts.map((interrupt) => interrupt.id)).toEqual(["i1"]);

      const answered = orch.respond("yes");
      expect(orch.interrupts).toEqual([]);
      expect(orch.interrupt).toBeUndefined();
      await vi.waitFor(() => expect(transport.stream).toHaveBeenCalledTimes(2));
      expect(transport.stream.mock.calls[1][0].command).toEqual({
        resume: { i1: "yes" },
      });

      open();
      await answered;
      expect(orch.interrupts).toEqual([]);
      orch.dispose();
    });

    it("rejects and shows the interrupt again when the answer can't be sent", async () => {
      const transport = {
        stream: vi
          .fn()
          .mockImplementationOnce(async () => createMockStream([interrupted]))
          .mockRejectedValueOnce(new Error("offline")),
      };
      const orch = new CustomStreamOrchestrator<TestState>(
        createOptions({ transport, threadId: "t1" })
      );
      await orch.submit({ messages: [] });

      await expect(orch.respond("yes")).rejects.toThrow("offline");
      expect(orch.interrupts.map((interrupt) => interrupt.id)).toEqual(["i1"]);

      orch.dispose();
    });

    it("rejects when no interrupt waits", async () => {
      const orch = new CustomStreamOrchestrator<TestState>(createOptions());

      await expect(orch.respond("yes")).rejects.toThrow("No pending interrupt");

      orch.dispose();
    });

    it("answers the interrupt `interrupt` shows, with no id given", async () => {
      const transport = createMockTransport([
        {
          event: "values",
          data: {
            messages: [],
            __interrupt__: [
              { id: "a", value: "first?" },
              { id: "b", value: "second?" },
            ],
          },
        },
      ]);
      const orch = new CustomStreamOrchestrator<TestState>(
        createOptions({ transport, threadId: "t1" })
      );
      await orch.submit({ messages: [] });
      expect(orch.interrupt?.id).toBe("a");

      await orch.respond("yes");

      expect(transport.stream.mock.calls[1][0].command.resume).toEqual({
        a: "yes",
      });
      orch.dispose();
    });

    it("resolves an answer once its run starts", async () => {
      const { transport, open } = gatedTransport();
      const orch = new CustomStreamOrchestrator<TestState>(
        createOptions({ transport, threadId: "t1" })
      );

      const answered = orch.respondAll({ i1: "yes" }).then(() => "resolved");
      const later = new Promise((resolve) => setTimeout(resolve, 50, "pending"));

      expect(await Promise.race([answered, later])).toBe("resolved");
      open();
      orch.dispose();
    });

    it("rejects an answer with no thread", async () => {
      const orch = new CustomStreamOrchestrator<TestState>(createOptions());

      await expect(orch.respondAll({ i1: "yes" })).rejects.toThrow(
        "No active thread"
      );

      orch.dispose();
    });

    it("respondAll sends every answer, update and goto in one resume command", async () => {
      const transport = createMockTransport();
      const orch = new CustomStreamOrchestrator<TestState>(
        createOptions({ transport, threadId: "t1" })
      );

      await orch.respondAll(
        { i1: "yes", i2: "no" },
        { update: { count: 1 }, goto: "next" }
      );

      expect(transport.stream.mock.calls[0][0].command).toEqual({
        resume: { i1: "yes", i2: "no" },
        update: { count: 1 },
        goto: "next",
      });

      orch.dispose();
    });
  });

  describe("run lifecycle", () => {
    const metadata = (runId: string) => ({
      event: "metadata",
      data: { run_id: runId },
    });
    const interrupted = {
      event: "values",
      data: { messages: [], __interrupt__: [{ id: "i1", value: "approve?" }] },
    };
    const failed = { event: "error", data: { error: "Boom", message: "boom" } };
    const subagentCall = (id: string) => ({
      event: "updates",
      data: {
        agent: {
          messages: [
            {
              id: `ai-${id}`,
              type: "ai",
              content: "",
              tool_calls: [
                {
                  id,
                  name: "task",
                  args: { subagent_type: "researcher", description: "look" },
                },
              ],
            },
          ],
        },
      },
    });
    const runsTransport = (...runs: { events: unknown[]; untilAborted?: boolean }[]) => ({
      stream: vi.fn().mockImplementation(async ({ signal }) => {
        const { events, untilAborted = false } = runs.shift() ?? { events: [] };
        return (async function* () {
          yield* events;
          if (untilAborted) {
            await new Promise((resolve) =>
              signal.addEventListener("abort", resolve)
            );
          }
        })();
      }),
    });

    it("calls onCreated once per run, with the id of its first metadata event", async () => {
      const onCreated = vi.fn();
      const orch = new CustomStreamOrchestrator<TestState>(
        createOptions({
          transport: createMockTransport([
            metadata("r1"),
            { event: "values", data: { messages: [] } },
            metadata("r1"),
          ]),
          threadId: "t1",
          onCreated,
        })
      );

      await orch.submit({ messages: [] });

      expect(onCreated.mock.calls).toEqual([
        [{ run_id: "r1", thread_id: "t1" }],
      ]);
      orch.dispose();
    });

    it("calls onRunEnd with how each run ended, by the time its submit resolves", async () => {
      const onRunEnd = vi.fn();
      const transport = runsTransport(
        { events: [metadata("r1"), { event: "values", data: { messages: [] } }] },
        { events: [metadata("r2"), interrupted] },
        { events: [metadata("r3"), failed] },
        { events: [], untilAborted: true }
      );
      const orch = new CustomStreamOrchestrator<TestState>(
        createOptions({ transport, threadId: "t1", onRunEnd })
      );

      await orch.submit({ messages: [] });
      await orch.submit({ messages: [] });
      await orch.submit({ messages: [] });
      const stopped = orch.submit({ messages: [] });
      await vi.waitFor(() => expect(transport.stream).toHaveBeenCalledTimes(4));
      await orch.stop();
      await stopped;

      expect(onRunEnd.mock.calls).toEqual([
        [{ runId: "r1", reason: "success" }],
        [{ runId: "r2", reason: "interrupt" }],
        [{ runId: "r3", reason: "error" }],
        [{ runId: undefined, reason: "stopped" }],
      ]);
      orch.dispose();
    });

    it("doesn't call onRunEnd for a run dispose() stops", async () => {
      const onRunEnd = vi.fn();
      const transport = runsTransport({ events: [], untilAborted: true });
      const orch = new CustomStreamOrchestrator<TestState>(
        createOptions({ transport, threadId: "t1", onRunEnd })
      );
      const run = orch.submit({ messages: [] });
      await vi.waitFor(() => expect(transport.stream).toHaveBeenCalledTimes(1));

      orch.dispose();
      await run;

      expect(onRunEnd).not.toHaveBeenCalled();
    });

    it("reports success for a resumed run whose stream sends no values", async () => {
      const onRunEnd = vi.fn();
      const transport = runsTransport(
        { events: [metadata("r1"), interrupted] },
        {
          events: [
            metadata("r2"),
            { event: "updates", data: { agent: { messages: [] } } },
          ],
        }
      );
      const orch = new CustomStreamOrchestrator<TestState>(
        createOptions({ transport, threadId: "t1", onRunEnd })
      );

      await orch.submit({ messages: [] });
      await orch.respond("yes");
      await vi.waitFor(() => expect(onRunEnd).toHaveBeenCalledTimes(2));

      expect(onRunEnd.mock.calls[1]).toEqual([
        { runId: "r2", reason: "success" },
      ]);
      orch.dispose();
    });

    it("reports an error, not a stop, when the transport times out on its own", async () => {
      const onRunEnd = vi.fn();
      const timeout = Object.assign(new Error("timed out"), {
        name: "TimeoutError",
      });
      const orch = new CustomStreamOrchestrator<TestState>(
        createOptions({
          transport: { stream: vi.fn().mockRejectedValue(timeout) },
          threadId: "t1",
          onRunEnd,
        })
      );

      await orch.submit({ messages: [] });

      expect(onRunEnd.mock.calls).toEqual([
        [{ runId: undefined, reason: "error" }],
      ]);
      orch.dispose();
    });

    it("reports an error for a stream that fails after a stop", async () => {
      const onCreated = vi.fn();
      const onRunEnd = vi.fn();
      const transport = {
        stream: vi.fn(async ({ signal }: { signal: AbortSignal }) =>
          (async function* () {
            yield metadata("r1");
            await new Promise((resolve) =>
              signal.addEventListener("abort", resolve)
            );
            throw new Error("connection closed");
          })()
        ),
      };
      const orch = new CustomStreamOrchestrator<TestState>(
        createOptions({ transport, threadId: "t1", onCreated, onRunEnd })
      );
      const run = orch.submit({ messages: [] });
      await vi.waitFor(() => expect(onCreated).toHaveBeenCalled());

      await orch.stop();
      await run;

      expect(onRunEnd.mock.calls).toEqual([[{ runId: "r1", reason: "error" }]]);
      orch.dispose();
    });

    it("logs a callback that throws, and goes on with the run and the next one", async () => {
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      onTestFinished(() => logged.mockRestore());
      const bug = new Error("app bug");
      const onRunEnd = vi.fn(() => {
        throw bug;
      });
      const orch = new CustomStreamOrchestrator<TestState>(
        createOptions({
          transport: createMockTransport([
            metadata("r1"),
            { event: "values", data: { messages: [] } },
          ]),
          threadId: "t1",
          onCreated: () => {
            throw bug;
          },
          onRunEnd,
        })
      );

      await orch.submit({ messages: [] });
      await orch.submit({ messages: [] });

      expect(onRunEnd.mock.calls).toEqual([
        [{ runId: "r1", reason: "success" }],
        [{ runId: "r1", reason: "success" }],
      ]);
      expect(logged).toHaveBeenCalledWith(bug);
      orch.dispose();
    });

    it("ends the subagents a failed or stopped run leaves open, and not an interrupted run's", async () => {
      const transport = runsTransport(
        { events: [subagentCall("call1"), failed] },
        { events: [subagentCall("call2")], untilAborted: true },
        { events: [subagentCall("call3"), interrupted] }
      );
      const orch = new CustomStreamOrchestrator<TestState>(
        createOptions({
          transport,
          threadId: "t1",
          subagentToolNames: ["task"],
          filterSubagentMessages: true,
        })
      );

      await orch.submit({ messages: [] });
      const stopped = orch.submit({ messages: [] });
      await vi.waitFor(() => expect(orch.subagents.has("call2")).toBe(true));
      await orch.stop();
      await stopped;
      await orch.submit({ messages: [] });

      expect(orch.subagents.get("call1")).toMatchObject({
        status: "error",
        error: "The run ended: error",
      });
      expect(orch.subagents.get("call2")).toMatchObject({
        status: "error",
        error: "The run ended: stopped",
      });
      expect(orch.subagents.get("call3")?.status).toBe("pending");
      orch.dispose();
    });

    it.each([
      { name: "removes a key", before: {} },
      { name: "puts back a key's value", before: { count: 1 } },
    ])(
      "a run that fails before sending values $name its input set, and keeps its message",
      async ({ before }) => {
        const orch = new CustomStreamOrchestrator<TestState>(
          createOptions({
            transport: runsTransport({ events: [failed] }),
            threadId: "t1",
            initialValues: { messages: [], ...before },
          })
        );

        await orch.submit({ messages: [human("h1", "hi")], count: 2 });

        const { messages, ...rest } = orch.values;
        expect(rest).toStrictEqual(before);
        expect(messages.map(({ id }) => id)).toEqual(["h1"]);
        orch.dispose();
      }
    );

    it("keeps the keys its input set when its run sends values, succeeds without them, or is stopped", async () => {
      const reply = { id: "ai1", type: "ai", content: "done" };
      const transport = runsTransport(
        { events: [{ event: "values", data: { messages: [], count: 3 } }, failed] },
        { events: [{ event: "messages", data: [reply, {}] }] },
        { events: [], untilAborted: true }
      );
      const orch = new CustomStreamOrchestrator<TestState>(
        createOptions({
          transport,
          threadId: "t1",
          initialValues: { messages: [], count: 1 },
        })
      );

      await orch.submit({ messages: [], count: 2 });
      expect(orch.values.count).toBe(3);

      await orch.submit({ messages: [], count: 4 });
      expect(orch.values).toMatchObject({ messages: [reply], count: 4 });

      const stopped = orch.submit({ messages: [], count: 5 });
      await vi.waitFor(() => expect(transport.stream).toHaveBeenCalledTimes(3));
      await orch.stop();
      await stopped;
      expect(orch.values.count).toBe(5);
      orch.dispose();
    });

    it("calls onThreadId when it switches to another thread", async () => {
      const onThreadId = vi.fn();
      const orch = new CustomStreamOrchestrator<TestState>(
        createOptions({ threadId: "t1", onThreadId })
      );

      orch.switchThread("t2");
      orch.switchThread("t2");
      await orch.hydrate("t3");
      orch.switchThread(null);

      expect(onThreadId.mock.calls).toEqual([["t2"], ["t3"]]);
      orch.dispose();
    });
  });

  describe("as a binding's engine", () => {
    it("hydrate() switches to another thread and resolves, reading nothing", async () => {
      const transport = createMockTransport();
      const orch = new CustomStreamOrchestrator<TestState>(
        createOptions({ transport, threadId: "t1" })
      );

      await orch.hydrate("t2");
      await orch.hydrate();

      expect(orch.threadId).toBe("t2");
      expect(transport.stream).not.toHaveBeenCalled();
      orch.dispose();
    });

    it("disposes a tick after activate()'s cleanup, unless activated again", async () => {
      const orch = new CustomStreamOrchestrator<TestState>(createOptions());
      const stop = vi.spyOn(orch.stream, "stop").mockResolvedValue(undefined);
      const tick = () => new Promise<void>((resolve) => queueTask(resolve));

      orch.activate()();
      orch.activate();
      await tick();
      expect(stop).not.toHaveBeenCalled();

      orch.activate()();
      await tick();
      expect(stop).toHaveBeenCalled();
    });

    it("disposes after activate()'s cleanup even when other code clears every pending timer", async () => {
      const orch = new CustomStreamOrchestrator<TestState>(createOptions());
      const stop = vi.spyOn(orch.stream, "stop").mockResolvedValue(undefined);

      const release = orch.activate();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      release();
      vi.clearAllTimers();
      vi.useRealTimers();
      await new Promise<void>((resolve) => queueTask(resolve));

      expect(stop).toHaveBeenCalled();
    });
  });

  describe("subagents", () => {
    it("returns empty subagents initially", () => {
      const orch = new CustomStreamOrchestrator<TestState>(createOptions());

      expect(orch.subagents.size).toBe(0);
      expect(orch.activeSubagents).toHaveLength(0);

      orch.dispose();
    });

    it("getSubagent returns undefined for unknown id", () => {
      const orch = new CustomStreamOrchestrator<TestState>(createOptions());

      expect(orch.getSubagent("unknown")).toBeUndefined();

      orch.dispose();
    });

    it("getSubagentsByType returns empty array", () => {
      const orch = new CustomStreamOrchestrator<TestState>(createOptions());

      expect(orch.getSubagentsByType("researcher")).toEqual([]);

      orch.dispose();
    });

    it("getSubagentsByMessage returns empty array", () => {
      const orch = new CustomStreamOrchestrator<TestState>(createOptions());

      expect(orch.getSubagentsByMessage("msg-1")).toEqual([]);

      orch.dispose();
    });

    it("reconstructSubagentsIfNeeded is safe to call", () => {
      const orch = new CustomStreamOrchestrator<TestState>(createOptions());

      expect(() => orch.reconstructSubagentsIfNeeded()).not.toThrow();

      orch.dispose();
    });
  });

  describe("getMessagesMetadata", () => {
    it("returns undefined when no metadata available", () => {
      const orch = new CustomStreamOrchestrator<TestState>(createOptions());

      /* eslint-disable @typescript-eslint/no-explicit-any */
      const result = orch.getMessagesMetadata({
        id: "msg-1",
        type: "human",
        content: "hi",
      } as any);
      /* eslint-enable @typescript-eslint/no-explicit-any */

      expect(result).toBeUndefined();

      orch.dispose();
    });
  });

  describe("interrupts", () => {
    it("returns empty array when no stream values", () => {
      const orch = new CustomStreamOrchestrator<TestState>(createOptions());

      expect(orch.interrupts).toEqual([]);
      expect(orch.interrupt).toBeUndefined();

      orch.dispose();
    });
  });

  describe("dispose", () => {
    it("stops the stream on dispose", () => {
      const orch = new CustomStreamOrchestrator<TestState>(createOptions());

      const stopSpy = vi
        .spyOn(orch.stream, "stop")
        .mockResolvedValue(undefined);

      orch.dispose();

      expect(stopSpy).toHaveBeenCalled();
    });

    it("stops notifications after dispose", () => {
      const orch = new CustomStreamOrchestrator<TestState>(createOptions());
      const listener = vi.fn();
      orch.subscribe(listener);
      listener.mockClear();

      orch.dispose();

      orch.setBranch("should-not-notify");
      expect(listener).not.toHaveBeenCalled();
    });
  });

  describe("stateKeys", () => {
    it("narrows initialValues, optimistic values and a run's streamed values", async () => {
      const { transport, open } = gatedTransport([
        {
          event: "values",
          data: { messages: [human("h1", "hi")], count: 2, files: ["a.txt"] },
        },
      ]);
      const orch = new CustomStreamOrchestrator<TestState>(
        createOptions({
          transport,
          stateKeys: ["count"],
          initialValues: { messages: [], count: 0, files: [] } as TestState,
        })
      );
      expect(orch.values).toEqual({ messages: [], count: 0 });

      const run = orch.submit({
        messages: [human("h1", "hi")],
        files: ["b.txt"],
      } as TestState);
      await vi.waitFor(() => expect(transport.stream).toHaveBeenCalled());
      expect(transport.stream.mock.calls[0][0].input).toMatchObject({
        files: ["b.txt"],
      });
      expect(Object.keys(orch.values).sort()).toEqual(["count", "messages"]);

      open();
      await run;
      expect(orch.values).toEqual({ messages: [human("h1", "hi")], count: 2 });
      orch.dispose();
    });
  });
});
