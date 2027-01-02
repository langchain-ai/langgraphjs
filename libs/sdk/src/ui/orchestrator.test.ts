import {
  describe,
  it,
  expect,
  vi,
  beforeEach,
  afterEach,
  onTestFinished,
  type Mock,
} from "vitest";
import {
  StreamOrchestrator,
  type OrchestratorAccessors,
  type StreamOrchestratorOptions,
} from "./orchestrator.js";
import type { AnyStreamOptions } from "./types.js";
import { ThreadCache } from "./thread-cache.js";
import { queueTask } from "./utils.js";
import { Client } from "../client.js";
import type { HeadlessToolImplementation } from "../headless-tools.js";
import { HumanMessage } from "@langchain/core/messages";

type TestState = {
  messages: Array<
    { id: string; content: string; type: string } & Record<string, unknown>
  >;
  count?: number;
};

async function flushMicrotasks(count = 4) {
  for (let i = 0; i < count; i += 1) {
    await Promise.resolve();
  }
}

let mockClients = 0;

function createMockClient(overrides?: Partial<Client>): Client {
  return {
    // As on a real client: the engine shares /info reads by this hash.
    "~configHash": `mock-${(mockClients += 1)}`,
    threads: {
      getState: vi.fn().mockResolvedValue({
        values: { messages: [] },
        checkpoint: {
          thread_id: "t1",
          checkpoint_id: "cp1",
          checkpoint_ns: "",
          checkpoint_map: null,
        },
        next: [],
        tasks: [],
        metadata: undefined,
        created_at: null,
        parent_checkpoint: null,
      }),
      getHistory: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockResolvedValue({ thread_id: "new-thread-1" }),
    },
    runs: {
      stream: vi.fn(),
      joinStream: vi.fn(),
      cancel: vi.fn().mockResolvedValue(undefined),
      create: vi.fn().mockResolvedValue({
        run_id: "run-1",
        created_at: new Date().toISOString(),
      }),
      list: vi.fn().mockResolvedValue([]),
      get: vi.fn().mockResolvedValue({ status: "success" }),
    },
    ...overrides,
  } as unknown as Client;
}

function createAccessors(client: Client): OrchestratorAccessors {
  return {
    getClient: () => client,
    getAssistantId: () => "test-assistant",
    getMessagesKey: () => "messages",
  };
}

function createOptions(
  overrides?: Partial<StreamOrchestratorOptions<TestState>>
): StreamOrchestratorOptions<TestState> {
  return {
    assistantId: "test-assistant",
    ...overrides,
  } as StreamOrchestratorOptions<TestState>;
}

function createSubagentStateValues(): TestState {
  return {
    messages: [
      { id: "m1", content: "research tires", type: "human" },
      {
        id: "m2",
        content: "",
        type: "ai",
        tool_calls: [
          {
            id: "task-1",
            name: "task",
            type: "tool_call",
            args: {
              description: "Calculate tire sizes",
              subagent_type: "researcher",
            },
          },
        ],
      },
      {
        id: "m3",
        content: "completed",
        type: "tool",
        name: "task",
        tool_call_id: "task-1",
      },
    ],
  };
}

function createThreadState(values: TestState) {
  return {
    values,
    checkpoint: {
      thread_id: "t1",
      checkpoint_id: "cp1",
      checkpoint_ns: "",
      checkpoint_map: null,
    },
    next: [],
    tasks: [],
    metadata: undefined,
    created_at: null,
    parent_checkpoint: null,
  };
}

describe("StreamOrchestrator", () => {
  let client: Client;
  let accessors: OrchestratorAccessors;

  beforeEach(() => {
    client = createMockClient();
    accessors = createAccessors(client);
  });

  describe("construction", () => {
    it("initialises with default state", () => {
      const orch = new StreamOrchestrator<TestState>(
        createOptions(),
        accessors
      );

      expect(orch.threadId).toBeUndefined();
      expect(orch.isLoading).toBe(false);
      expect(orch.values).toEqual({});
      expect(orch.error).toBeUndefined();
      expect(orch.branch).toBe("");
      expect(orch.queueSize).toBe(0);
      expect(orch.queueEntries).toHaveLength(0);
      expect(orch.isThreadLoading).toBe(false);

      orch.dispose();
    });

    it("respects initialValues option", () => {
      const initial: TestState = {
        messages: [{ id: "1", content: "hi", type: "human" }],
      };
      const orch = new StreamOrchestrator<TestState>(
        createOptions({ initialValues: initial }),
        accessors
      );

      expect(orch.values).toEqual(initial);
      expect(orch.messages).toHaveLength(1);

      orch.dispose();
    });

    it("computes historyLimit from fetchStateHistory", () => {
      const orchFalse = new StreamOrchestrator<TestState>(
        createOptions({ fetchStateHistory: false }),
        accessors
      );
      expect(orchFalse.historyLimit).toBe(false);
      orchFalse.dispose();

      const orchTrue = new StreamOrchestrator<TestState>(
        createOptions({ fetchStateHistory: true }),
        accessors
      );
      expect(orchTrue.historyLimit).toBe(true);
      orchTrue.dispose();

      const orchObj = new StreamOrchestrator<TestState>(
        createOptions({ fetchStateHistory: { limit: 5 } }),
        accessors
      );
      expect(orchObj.historyLimit).toBe(5);
      orchObj.dispose();
    });
  });

  describe("subscription", () => {
    it("notifies listeners on state changes", () => {
      const orch = new StreamOrchestrator<TestState>(
        createOptions(),
        accessors
      );
      const listener = vi.fn();

      orch.subscribe(listener);
      orch.setBranch("b1");

      expect(listener).toHaveBeenCalled();

      orch.dispose();
    });

    it("returns unsubscribe function", () => {
      const orch = new StreamOrchestrator<TestState>(
        createOptions(),
        accessors
      );
      const listener = vi.fn();

      const unsub = orch.subscribe(listener);
      listener.mockClear();

      unsub();
      orch.setBranch("b2");

      expect(listener).not.toHaveBeenCalled();

      orch.dispose();
    });

    it("getSnapshot increments on changes", () => {
      const orch = new StreamOrchestrator<TestState>(
        createOptions(),
        accessors
      );

      const v0 = orch.getSnapshot();
      orch.setBranch("b1");
      const v1 = orch.getSnapshot();

      expect(v1).toBeGreaterThan(v0);

      orch.dispose();
    });
  });

  describe("thread ID management", () => {
    it("setThreadId updates threadId and triggers history fetch", async () => {
      const orch = new StreamOrchestrator<TestState>(
        createOptions({ fetchStateHistory: true }),
        accessors
      );

      const listener = vi.fn();
      orch.subscribe(listener);

      orch.setThreadId("thread-123");

      expect(orch.threadId).toBe("thread-123");
      expect(listener).toHaveBeenCalled();

      await vi.waitFor(() => {
        expect(client.threads.getHistory).toHaveBeenCalledWith("thread-123", {
          limit: 10,
        });
      });

      orch.dispose();
    });

    it("setThreadId to same value is a no-op", () => {
      const orch = new StreamOrchestrator<TestState>(
        createOptions(),
        accessors
      );

      orch.setThreadId("t1");
      const listener = vi.fn();
      orch.subscribe(listener);

      orch.setThreadId("t1");

      expect(listener).not.toHaveBeenCalled();

      orch.dispose();
    });

    it("setThreadId to undefined clears history", () => {
      const orch = new StreamOrchestrator<TestState>(
        createOptions(),
        accessors
      );
      orch.setThreadId("t1");

      orch.setThreadId(undefined);

      expect(orch.threadId).toBeUndefined();
      expect(orch.historyData.data).toBeUndefined();

      orch.dispose();
    });

    it("initThreadId fetches history for the given thread", async () => {
      const orch = new StreamOrchestrator<TestState>(
        createOptions({ fetchStateHistory: true }),
        accessors
      );

      orch.initThreadId("init-thread");

      expect(orch.threadId).toBe("init-thread");

      await vi.waitFor(() => {
        expect(client.threads.getHistory).toHaveBeenCalledWith("init-thread", {
          limit: 10,
        });
      });

      orch.dispose();
    });

    it("initThreadId with undefined does not fetch", () => {
      const orch = new StreamOrchestrator<TestState>(
        createOptions(),
        accessors
      );

      orch.initThreadId(undefined);

      expect(orch.threadId).toBeUndefined();
      expect(client.threads.getHistory).not.toHaveBeenCalled();

      orch.dispose();
    });
  });

  describe("history management", () => {
    const pendingToolState = () => ({
      ...createThreadState({ messages: [] }),
      next: ["tools"],
      tasks: [
        {
          id: "task-1",
          name: "tools",
          error: null,
          interrupts: [
            {
              id: "int-1",
              value: {
                type: "tool",
                toolCall: {
                  id: "call-1",
                  name: "get_weather",
                  args: { city: "SF" },
                },
              },
            },
          ],
        },
      ],
    });
    const weatherTool = (): HeadlessToolImplementation<
      { city: string },
      string
    > => ({
      tool: { name: "get_weather" },
      execute: vi.fn().mockResolvedValue("sunny"),
    });

    it("fetches history and updates historyData on success", async () => {
      const historyEntries = [
        {
          values: { messages: [{ id: "m1", content: "hello", type: "human" }] },
          checkpoint: {
            thread_id: "t1",
            checkpoint_id: "cp1",
            checkpoint_ns: "",
            checkpoint_map: null,
          },
          next: [],
          tasks: [],
          metadata: undefined,
          created_at: null,
          parent_checkpoint: null,
        },
      ];
      (client.threads.getHistory as ReturnType<typeof vi.fn>).mockResolvedValue(
        historyEntries
      );

      const orch = new StreamOrchestrator<TestState>(
        createOptions({ fetchStateHistory: true }),
        accessors
      );

      orch.initThreadId("t1");

      await vi.waitFor(() => {
        expect(orch.historyData.data).toEqual(historyEntries);
        expect(orch.historyData.isLoading).toBe(false);
        expect(orch.historyData.error).toBeUndefined();
      });

      expect(orch.values.messages).toHaveLength(1);
      expect(orch.values.messages[0].content).toBe("hello");

      orch.dispose();
    });

    it("re-fetches history with a mutate detached from historyData", async () => {
      const first = [createThreadState({ messages: [] })];
      const second = [
        createThreadState({
          messages: [{ id: "m1", content: "hello", type: "human" }],
        }),
      ];
      const getHistory = client.threads.getHistory as ReturnType<typeof vi.fn>;
      getHistory.mockResolvedValueOnce(first).mockResolvedValueOnce(second);

      const orch = new StreamOrchestrator<TestState>(
        createOptions({ fetchStateHistory: true }),
        accessors
      );
      onTestFinished(() => orch.dispose());

      orch.initThreadId("t1");
      await vi.waitFor(() => expect(orch.historyData.data).toEqual(first));

      const { mutate } = orch.historyData;
      await expect(mutate()).resolves.toEqual(second);
      expect(getHistory).toHaveBeenLastCalledWith("t1", expect.anything());
      expect(orch.historyData.data).toEqual(second);
    });

    it("handles history fetch error", async () => {
      const error = new Error("Network error");
      (client.threads.getHistory as ReturnType<typeof vi.fn>).mockRejectedValue(
        error
      );
      const onError = vi.fn();

      const orch = new StreamOrchestrator<TestState>(
        createOptions({ onError, fetchStateHistory: true }),
        accessors
      );

      orch.initThreadId("t-err");

      await vi.waitFor(() => {
        expect(orch.historyData.error).toBe(error);
        expect(orch.historyData.isLoading).toBe(false);
      });

      expect(onError).toHaveBeenCalledWith(error, undefined);

      orch.dispose();
    });

    it("uses getState when historyLimit is false", async () => {
      const orch = new StreamOrchestrator<TestState>(
        createOptions({ fetchStateHistory: false }),
        accessors
      );

      orch.activate();
      orch.initThreadId("t1");

      await vi.waitFor(() => {
        expect(client.threads.getState).toHaveBeenCalledWith("t1");
      });
      expect(client.threads.getHistory).not.toHaveBeenCalled();

      orch.dispose();
    });

    it("runs a pending headless tool found in the snapshot once and resumes", async () => {
      const toolImpl = weatherTool();
      (client.threads.getState as Mock).mockResolvedValue(pendingToolState());
      (client.runs.stream as Mock).mockImplementation(() =>
        (async function* () {})()
      );

      const orch = new StreamOrchestrator<TestState>(
        createOptions({ tools: [toolImpl] }),
        accessors
      );
      orch.activate();
      orch.initThreadId("t1");

      await vi.waitFor(() => expect(client.runs.stream).toHaveBeenCalled());
      await flushMicrotasks(20);

      expect(toolImpl.execute).toHaveBeenCalledTimes(1);
      expect(toolImpl.execute).toHaveBeenCalledWith({ city: "SF" });
      expect(client.runs.stream).toHaveBeenCalledTimes(1);
      expect(client.runs.stream).toHaveBeenCalledWith(
        "t1",
        "test-assistant",
        expect.objectContaining({
          command: expect.objectContaining({
            resume: { "int-1": { "call-1": "sunny" } },
          }),
        })
      );

      orch.dispose();
    });

    it("does not run a pending headless tool from a load that lands after dispose()", async () => {
      const toolImpl = weatherTool();
      let serveHead!: (state: unknown) => void;
      (client.threads.getState as Mock).mockReturnValueOnce(
        new Promise((resolve) => {
          serveHead = resolve;
        })
      );
      const orch = new StreamOrchestrator<TestState>(
        createOptions({ tools: [toolImpl] }),
        accessors
      );
      orch.activate();
      orch.initThreadId("t1");
      await vi.waitFor(() =>
        expect(client.threads.getState).toHaveBeenCalledWith("t1")
      );

      orch.dispose();
      serveHead(pendingToolState());
      await orch.hydrationPromise;
      await flushMicrotasks(20);

      expect(toolImpl.execute).not.toHaveBeenCalled();
      expect(client.runs.stream).not.toHaveBeenCalled();
    });

    it("does not start a headless tool scheduled just before dispose()", async () => {
      const toolImpl = weatherTool();
      (client.threads.getState as Mock).mockResolvedValue(pendingToolState());
      const orch = new StreamOrchestrator<TestState>(
        createOptions({ tools: [toolImpl] }),
        accessors
      );
      let disposed = false;
      orch.subscribe(() => {
        if (orch.runsHeadlessTools && !disposed) {
          disposed = true;
          orch.dispose();
        }
      });
      orch.activate();
      orch.initThreadId("t1");
      await vi.waitFor(() => expect(disposed).toBe(true));
      await flushMicrotasks(20);

      expect(toolImpl.execute).not.toHaveBeenCalled();
      expect(orch.runsHeadlessTools).toBe(false);
      expect(client.runs.stream).not.toHaveBeenCalled();
    });

    it("does not resume a headless tool that answers after dispose()", async () => {
      let answer!: (result: string) => void;
      const toolImpl: HeadlessToolImplementation<{ city: string }, string> = {
        tool: { name: "get_weather" },
        execute: vi.fn(
          () =>
            new Promise<string>((resolve) => {
              answer = resolve;
            })
        ),
      };
      (client.threads.getState as Mock).mockResolvedValue(pendingToolState());
      const orch = new StreamOrchestrator<TestState>(
        createOptions({ tools: [toolImpl] }),
        accessors
      );
      orch.activate();
      orch.initThreadId("t1");
      await vi.waitFor(() => expect(toolImpl.execute).toHaveBeenCalled());

      orch.dispose();
      answer("sunny");
      await flushMicrotasks(20);

      expect(client.runs.stream).not.toHaveBeenCalled();
    });

    it("waits for a rejoined run to end before running a pending headless tool", async () => {
      const toolImpl = weatherTool();
      let serveHead!: (state: unknown) => void;
      (client.threads.getState as Mock)
        .mockReturnValueOnce(
          new Promise((resolve) => {
            serveHead = resolve;
          })
        )
        .mockResolvedValue(pendingToolState());
      let endRun!: () => void;
      (client.runs.joinStream as Mock).mockImplementationOnce(() =>
        (async function* () {
          await new Promise<void>((resolve) => {
            endRun = resolve;
          });
          yield { event: "values", data: { messages: [] } };
        })()
      );
      (client.runs.stream as Mock).mockImplementation(() =>
        (async function* () {})()
      );

      const orch = new StreamOrchestrator<TestState>(
        createOptions({ tools: [toolImpl] }),
        accessors
      );
      orch.activate();
      orch.initThreadId("t1");
      const join = orch.joinStream("run-1");
      serveHead(pendingToolState());
      await vi.waitFor(() => expect(orch.historyData.isLoading).toBe(false));
      await flushMicrotasks(20);
      expect(toolImpl.execute).not.toHaveBeenCalled();

      endRun();
      await join;
      await vi.waitFor(() => expect(client.runs.stream).toHaveBeenCalled());
      await flushMicrotasks(20);

      expect(toolImpl.execute).toHaveBeenCalledTimes(1);
      expect(client.runs.stream).toHaveBeenCalledTimes(1);

      orch.dispose();
    });

    describe("a pending tool in a load that lands after a run starts", () => {
      const answered = () =>
        (async function* () {
          yield { event: "values", data: { messages: [] } };
        })();

      function loadPendingTool() {
        let serveHead!: (state: unknown) => void;
        (client.threads.getState as Mock).mockReturnValueOnce(
          new Promise((resolve) => {
            serveHead = resolve;
          })
        );
        return () => serveHead(pendingToolState());
      }

      it("does not run when the load resolves after a joined run ends", async () => {
        const toolImpl = weatherTool();
        const serveHead = loadPendingTool();
        (client.runs.joinStream as Mock).mockImplementationOnce(answered);
        const orch = new StreamOrchestrator<TestState>(
          createOptions({ tools: [toolImpl] }),
          accessors
        );
        orch.activate();
        orch.initThreadId("t1");

        await orch.joinStream("run-1");
        serveHead();
        await vi.waitFor(() => expect(orch.historyData.isLoading).toBe(false));
        await flushMicrotasks(20);

        expect(toolImpl.execute).not.toHaveBeenCalled();
        orch.dispose();
      });

      it("does not run when the load lands while a resume submit waits for it", async () => {
        const toolImpl = weatherTool();
        const serveHead = loadPendingTool();
        (client.runs.stream as Mock).mockImplementationOnce(answered);
        const orch = new StreamOrchestrator<TestState>(
          createOptions({ tools: [toolImpl] }),
          accessors
        );
        orch.activate();
        orch.initThreadId("t1");

        const resumed = orch.submit(
          { messages: [] },
          { command: { resume: "yes" } }
        );
        serveHead();
        await resumed;
        await flushMicrotasks(20);

        expect(toolImpl.execute).not.toHaveBeenCalled();
        orch.dispose();
      });
    });

    it("does not run a pending tool from the read after stop()", async () => {
      const toolImpl = weatherTool();
      (client.threads.getHistory as Mock).mockResolvedValue([
        createThreadState({ messages: [] }),
      ]);
      const orch = new StreamOrchestrator<TestState>(
        createOptions({ fetchStateHistory: true, tools: [toolImpl] }),
        accessors
      );
      orch.activate();
      orch.initThreadId("t1");
      await vi.waitFor(() => expect(orch.historyData.isLoading).toBe(false));
      (client.runs.joinStream as Mock).mockImplementationOnce(
        (
          _threadId: string,
          _runId: string,
          { signal }: { signal: AbortSignal }
        ) =>
          (async function* () {
            await new Promise((_resolve, reject) => {
              signal.addEventListener("abort", () => reject(signal.reason));
            });
            yield { event: "values", data: { messages: [] } };
          })()
      );
      let serveHead!: (states: unknown) => void;
      (client.threads.getHistory as Mock).mockReturnValueOnce(
        new Promise((resolve) => {
          serveHead = resolve;
        })
      );

      const join = orch.joinStream("run-1");
      await flushMicrotasks();
      const stopping = orch.stop();
      await join;
      serveHead([pendingToolState()]);
      await stopping;
      await flushMicrotasks(20);

      expect(toolImpl.execute).not.toHaveBeenCalled();

      orch.dispose();
    });

    it("does not run a pending tool from a read that lands after a thread switch", async () => {
      const toolImpl = weatherTool();
      (client.threads.getState as Mock).mockResolvedValue({
        ...createThreadState({ messages: [] }),
        next: ["review"],
        tasks: [
          {
            id: "task-0",
            name: "review",
            error: null,
            interrupts: [{ id: "int-0", value: "approve?" }],
          },
        ],
      });
      const orch = new StreamOrchestrator<TestState>(
        createOptions({ tools: [toolImpl] }),
        accessors
      );
      orch.activate();
      orch.initThreadId("t1");
      await vi.waitFor(() => expect(orch.historyData.isLoading).toBe(false));
      let finishRead!: (state: unknown) => void;
      (client.threads.getState as Mock)
        .mockReturnValueOnce(
          new Promise((resolve) => {
            finishRead = resolve;
          })
        )
        .mockResolvedValue(createThreadState({ messages: [] }));
      (client.runs.stream as Mock).mockImplementationOnce(() =>
        (async function* () {
          yield { event: "values", data: { messages: [] } };
        })()
      );

      const run = orch.submit({ messages: [] }, { command: { resume: "yes" } });
      await vi.waitFor(() =>
        expect(client.threads.getState).toHaveBeenCalledTimes(2)
      );
      orch.switchThread("t2");
      finishRead(pendingToolState());
      await run;
      await flushMicrotasks(20);

      expect(orch.threadId).toBe("t2");
      expect(toolImpl.execute).not.toHaveBeenCalled();

      orch.dispose();
    });

    it.each([
      { shownWhenToolEnds: "t1", resumedThreads: ["t1"] },
      { shownWhenToolEnds: "t2", resumedThreads: [] },
    ])(
      "resumes a pending tool's thread only if it is still shown when the tool ends ($shownWhenToolEnds)",
      async ({ shownWhenToolEnds, resumedThreads }) => {
        let finishTool!: (result: string) => void;
        const toolImpl = {
          tool: { name: "get_weather" },
          execute: vi.fn(
            () =>
              new Promise<string>((resolve) => {
                finishTool = resolve;
              })
          ),
        };
        (client.threads.getState as Mock).mockResolvedValue(pendingToolState());
        (client.runs.stream as Mock).mockImplementation(() =>
          (async function* () {})()
        );
        const orch = new StreamOrchestrator<TestState>(
          createOptions({ tools: [toolImpl] }),
          accessors
        );
        orch.activate();
        orch.initThreadId("t1");
        await vi.waitFor(() => expect(toolImpl.execute).toHaveBeenCalled());
        (client.threads.getState as Mock).mockResolvedValue(
          createThreadState({ messages: [] })
        );

        orch.switchThread(shownWhenToolEnds);
        finishTool("sunny");
        await flushMicrotasks(20);

        expect(
          (client.runs.stream as Mock).mock.calls.map(([threadId]) => threadId)
        ).toEqual(resumedThreads);
        orch.dispose();
      }
    );

    it("runs a pending tool again when its thread is reopened after a switch dropped its result", async () => {
      let finishFirstRun!: (result: string) => void;
      const toolImpl = {
        tool: { name: "get_weather" },
        execute: vi
          .fn()
          .mockReturnValueOnce(
            new Promise<string>((resolve) => {
              finishFirstRun = resolve;
            })
          )
          .mockResolvedValue("sunny"),
      };
      (client.threads.getState as Mock).mockImplementation(
        async (threadId: string) =>
          threadId === "t1"
            ? pendingToolState()
            : createThreadState({ messages: [] })
      );
      (client.runs.stream as Mock).mockImplementation(() =>
        (async function* () {})()
      );
      const orch = new StreamOrchestrator<TestState>(
        createOptions({ tools: [toolImpl] }),
        accessors
      );
      orch.activate();
      orch.initThreadId("t1");
      await vi.waitFor(() => expect(toolImpl.execute).toHaveBeenCalled());
      orch.switchThread("t2");
      finishFirstRun("stale");
      await flushMicrotasks(20);

      orch.switchThread("t1");
      await vi.waitFor(() => expect(orch.historyData.isLoading).toBe(false));
      await flushMicrotasks(20);

      expect(toolImpl.execute).toHaveBeenCalledTimes(2);
      expect(
        (client.runs.stream as Mock).mock.calls.map(([threadId]) => threadId)
      ).toEqual(["t1"]);
      orch.dispose();
    });

    it("isThreadLoading is true while loading with no data", () => {
      (client.threads.getHistory as ReturnType<typeof vi.fn>).mockReturnValue(
        new Promise(() => {})
      );

      const orch = new StreamOrchestrator<TestState>(
        createOptions({ fetchStateHistory: true }),
        accessors
      );

      orch.initThreadId("t1");

      expect(orch.isThreadLoading).toBe(true);

      orch.dispose();
    });
  });

  describe("branch management", () => {
    it("setBranch updates branch and notifies", () => {
      const orch = new StreamOrchestrator<TestState>(
        createOptions(),
        accessors
      );
      const listener = vi.fn();
      orch.subscribe(listener);

      orch.setBranch("branch-1");

      expect(orch.branch).toBe("branch-1");
      expect(listener).toHaveBeenCalled();

      orch.dispose();
    });

    it("setBranch with same value is a no-op", () => {
      const orch = new StreamOrchestrator<TestState>(
        createOptions(),
        accessors
      );

      orch.setBranch("x");
      const listener = vi.fn();
      orch.subscribe(listener);

      orch.setBranch("x");

      expect(listener).not.toHaveBeenCalled();

      orch.dispose();
    });

    it("a thread switch resets the selected branch", () => {
      const orch = new StreamOrchestrator<TestState>(
        createOptions(),
        accessors
      );
      orch.initThreadId("t1");
      orch.setBranch("cp-1");

      orch.switchThread("t2");

      expect(orch.branch).toBe("");
      orch.dispose();
    });
  });

  describe("implicit checkpoint", () => {
    const checkpoint = (checkpoint_id: string) => ({
      thread_id: "t1",
      checkpoint_id,
      checkpoint_ns: "",
      checkpoint_map: null,
    });
    const state = (id: string, parent?: string) => ({
      ...createThreadState({ messages: [] }),
      checkpoint: checkpoint(id),
      parent_checkpoint: parent ? checkpoint(parent) : null,
    });

    const sentCheckpoint = async (history: unknown[], branch = "") => {
      (client.threads.getHistory as Mock).mockResolvedValue(history);
      (client.runs.stream as Mock).mockImplementation(() =>
        (async function* () {})()
      );
      const orch = new StreamOrchestrator<TestState>(
        createOptions({ fetchStateHistory: true }),
        accessors
      );
      orch.initThreadId("t1");
      await vi.waitFor(() => expect(orch.historyData.isLoading).toBe(false));
      orch.setBranch(branch);

      await orch.submit({ messages: [] });

      orch.dispose();
      return (client.runs.stream as Mock).mock.calls[0][2].checkpoint;
    };

    it("does not pin the cached head when the latest branch is shown", async () => {
      const history = [state("cp-b", "cp-a"), state("cp-a")];
      expect(await sentCheckpoint(history)).toBeUndefined();
    });

    it("does not pin the head for a submit with interrupt during a run", async () => {
      (client.threads.getHistory as Mock).mockResolvedValue([state("cp-1")]);
      (client.runs.stream as Mock).mockImplementation(() =>
        (async function* () {})()
      );
      const orch = new StreamOrchestrator<TestState>(
        createOptions({ fetchStateHistory: true }),
        accessors
      );
      orch.initThreadId("t1");
      await vi.waitFor(() => expect(orch.historyData.isLoading).toBe(false));
      (client.threads.getHistory as Mock).mockResolvedValue([
        state("cp-2", "cp-1"),
        state("cp-1"),
      ]);

      const first = orch.submit({ messages: [] });
      await orch.submit({ messages: [] }, { multitaskStrategy: "interrupt" });
      await first;

      orch.dispose();
      const second = (client.runs.stream as Mock).mock.calls[1][2];
      expect(second.checkpoint).toBeUndefined();
    });

    it.each([
      {
        view: "an older branch picked with setBranch",
        history: [state("cp-b", "cp-r"), state("cp-a", "cp-r"), state("cp-r")],
        branch: "cp-a",
        shownHead: "cp-a",
      },
      {
        view: "the default branch, not the newest",
        history: [
          state("cp-a2", "cp-a"),
          state("cp-b", "cp-r"),
          state("cp-a", "cp-r"),
          state("cp-r"),
        ],
        branch: "",
        shownHead: "cp-b",
      },
    ])(
      "still forks from the shown head on $view",
      async ({ history, branch, shownHead }) => {
        const sent = await sentCheckpoint(history, branch);
        expect(sent?.checkpoint_id).toBe(shownHead);
      }
    );
  });

  describe("computed values", () => {
    it("error falls through history error chain", () => {
      const orch = new StreamOrchestrator<TestState>(
        createOptions(),
        accessors
      );

      expect(orch.error).toBeUndefined();

      orch.dispose();
    });

    it("interrupts returns empty when loading", () => {
      const orch = new StreamOrchestrator<TestState>(
        createOptions(),
        accessors
      );

      expect(orch.interrupts).toEqual([]);

      orch.dispose();
    });

    it("flatHistory throws when fetchStateHistory is false", () => {
      const orch = new StreamOrchestrator<TestState>(
        createOptions({ fetchStateHistory: false }),
        accessors
      );

      expect(() => orch.flatHistory).toThrow(
        "`fetchStateHistory` must be set to `true` to use `history`"
      );

      orch.dispose();
    });

    it("experimental_branchTree throws when fetchStateHistory is false", () => {
      const orch = new StreamOrchestrator<TestState>(
        createOptions({ fetchStateHistory: false }),
        accessors
      );

      expect(() => orch.experimental_branchTree).toThrow(
        "`fetchStateHistory` must be set to `true` to use `experimental_branchTree`"
      );

      orch.dispose();
    });

    it("messages returns messages from values using accessor key", () => {
      const customAccessors: OrchestratorAccessors = {
        ...accessors,
        getMessagesKey: () => "chat",
      };
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      /* eslint-disable @typescript-eslint/no-explicit-any */
      const orch = new StreamOrchestrator<any>(
        {
          assistantId: "test",
          initialValues: { chat: [{ id: "1", content: "yo", type: "human" }] },
        } as any,
        customAccessors
      );
      /* eslint-enable @typescript-eslint/no-explicit-any */

      expect(orch.messages).toHaveLength(1);

      orch.dispose();
    });

    it("filters headless tool interrupts from user-facing accessors", async () => {
      const toolImpl: HeadlessToolImplementation<{ city: string }, string> = {
        tool: { name: "get_weather" },
        execute: vi.fn().mockResolvedValue("sunny"),
      };
      const streamValues = {
        __interrupt__: [
          {
            id: "tool-int",
            value: {
              type: "tool",
              toolCall: {
                id: "call-1",
                name: "get_weather",
                args: { city: "SF" },
              },
            },
          },
        ],
        messages: [],
      };
      const mockStream = {
        async *[Symbol.asyncIterator]() {
          yield { event: "values" as const, data: streamValues };
        },
      };
      (client.runs.stream as ReturnType<typeof vi.fn>).mockReturnValue(mockStream);

      const orch = new StreamOrchestrator<TestState>(
        createOptions({ tools: [toolImpl] }),
        accessors
      );

      await orch.submit({ messages: [] });
      await flushMicrotasks();

      expect(orch.interrupts).toEqual([]);
      expect(orch.interrupt).toBeUndefined();
      expect(toolImpl.execute).toHaveBeenCalledWith({ city: "SF" });
      expect(client.runs.stream).toHaveBeenCalledTimes(1);
      expect(client.runs.create).toHaveBeenCalledWith(
        expect.any(String),
        "test-assistant",
        expect.objectContaining({
          command: expect.objectContaining({
            resume: { "tool-int": { "call-1": "sunny" } },
          }),
          multitaskStrategy: "enqueue",
        })
      );
      expect(client.runs.joinStream).toHaveBeenCalledWith(
        expect.any(String),
        "run-1",
        expect.anything()
      );

      orch.dispose();
    });
  });

  describe("strict resume", () => {
    it("passes strictResume from submit to the run", async () => {
      (client.runs.stream as Mock).mockImplementation(() =>
        (async function* () {})()
      );
      const orch = new StreamOrchestrator<TestState>(
        createOptions(),
        accessors
      );
      orch.initThreadId("t1");
      await vi.waitFor(() => expect(orch.historyData.isLoading).toBe(false));

      await orch.submit(
        { messages: [] },
        { command: { resume: "yes" }, strictResume: true }
      );

      orch.dispose();
      expect((client.runs.stream as Mock).mock.calls[0][2]).toMatchObject({
        strictResume: true,
      });
    });
  });

  describe("queue management", () => {
    it("cancelQueueItem removes entry and cancels on server", async () => {
      const orch = new StreamOrchestrator<TestState>(
        createOptions(),
        accessors
      );
      orch.initThreadId("t1");

      orch.pendingRuns.add({
        id: "run-1",
        values: { messages: [] },
        createdAt: new Date(),
      });

      expect(orch.queueSize).toBe(1);

      const removed = await orch.cancelQueueItem("run-1");

      expect(removed).toBe(true);
      expect(orch.queueSize).toBe(0);
      expect(client.runs.cancel).toHaveBeenCalledWith("t1", "run-1");

      orch.dispose();
    });

    it("cancelQueueItem returns false for unknown id", async () => {
      const orch = new StreamOrchestrator<TestState>(
        createOptions(),
        accessors
      );
      orch.initThreadId("t1");

      const removed = await orch.cancelQueueItem("nonexistent");

      expect(removed).toBe(false);
      expect(client.runs.cancel).not.toHaveBeenCalled();

      orch.dispose();
    });

    it("clearQueue removes all entries and cancels on server", async () => {
      const orch = new StreamOrchestrator<TestState>(
        createOptions(),
        accessors
      );
      orch.initThreadId("t1");

      orch.pendingRuns.add({ id: "r1", values: null, createdAt: new Date() });
      orch.pendingRuns.add({ id: "r2", values: null, createdAt: new Date() });

      expect(orch.queueSize).toBe(2);

      await orch.clearQueue();

      expect(orch.queueSize).toBe(0);
      expect(client.runs.cancel).toHaveBeenCalledTimes(2);

      orch.dispose();
    });

    it("queues a submit made while streaming with the same stream modes", async () => {
      let submitSignal: AbortSignal | undefined;
      (client.runs.stream as ReturnType<typeof vi.fn>).mockImplementation(
        (
          _threadId: string,
          _assistantId: string,
          payload: { signal: AbortSignal }
        ) => {
          submitSignal = payload.signal;
          return {
            async *[Symbol.asyncIterator]() {
              yield { event: "values" as const, data: { messages: [] } };
              await new Promise<never>((_resolve, reject) => {
                submitSignal?.addEventListener("abort", () => {
                  const err = new Error("The operation was aborted");
                  err.name = "AbortError";
                  reject(err);
                });
              });
            },
          };
        }
      );

      const orch = new StreamOrchestrator<TestState>(
        createOptions(),
        accessors
      );
      orch.initThreadId("t1");
      orch.trackStreamMode("messages-tuple");

      const firstSubmit = orch.submit({ messages: [] });
      await flushMicrotasks();
      expect(orch.isLoading).toBe(true);

      await orch.submit({ messages: [] });

      expect(orch.queueSize).toBe(1);
      expect(client.runs.create).toHaveBeenCalledWith(
        "t1",
        "test-assistant",
        expect.objectContaining({
          multitaskStrategy: "enqueue",
          streamMode: expect.arrayContaining(["values", "messages-tuple"]),
        })
      );

      await orch.stop();
      await firstSubmit;
      orch.dispose();
    });

    it("forwards multitaskStrategy 'reject' while streaming and reports the server error", async () => {
      let submitSignal: AbortSignal | undefined;
      (client.runs.stream as ReturnType<typeof vi.fn>).mockImplementation(
        (
          _threadId: string,
          _assistantId: string,
          payload: { signal: AbortSignal }
        ) => {
          submitSignal = payload.signal;
          return {
            async *[Symbol.asyncIterator]() {
              yield { event: "values" as const, data: { messages: [] } };
              await new Promise<never>((_resolve, reject) => {
                submitSignal?.addEventListener("abort", () => {
                  const err = new Error("The operation was aborted");
                  err.name = "AbortError";
                  reject(err);
                });
              });
            },
          };
        }
      );
      const conflict = new Error("HTTP 409: Thread is busy");
      (client.runs.create as ReturnType<typeof vi.fn>).mockRejectedValue(
        conflict
      );

      const onError = vi.fn();
      const submitOnError = vi.fn();
      const orch = new StreamOrchestrator<TestState>(
        createOptions({ onError }),
        accessors
      );
      orch.initThreadId("t1");

      const firstSubmit = orch.submit({ messages: [] });
      await vi.waitFor(() => {
        expect(orch.isLoading).toBe(true);
      });

      await orch.submit(
        { messages: [] },
        { multitaskStrategy: "reject", onError: submitOnError }
      );

      expect(client.runs.create).toHaveBeenCalledWith(
        "t1",
        "test-assistant",
        expect.objectContaining({ multitaskStrategy: "reject" })
      );
      expect(onError).toHaveBeenCalledWith(conflict, undefined);
      expect(submitOnError).toHaveBeenCalledWith(conflict, undefined);
      expect(orch.queueSize).toBe(0);

      await orch.stop();
      await firstSubmit;
      orch.dispose();
    });
  });

  describe("switchThread", () => {
    it("updates threadId and clears stream", () => {
      const onThreadId = vi.fn();
      const orch = new StreamOrchestrator<TestState>(
        createOptions({ onThreadId }),
        accessors
      );
      orch.initThreadId("t1");

      const clearSpy = vi.spyOn(orch.stream, "clear");

      orch.switchThread("t2");

      expect(orch.threadId).toBe("t2");
      expect(clearSpy).toHaveBeenCalled();
      expect(onThreadId).toHaveBeenCalledWith("t2");

      orch.dispose();
    });

    it("switchThread to null resets threadId", () => {
      const orch = new StreamOrchestrator<TestState>(
        createOptions(),
        accessors
      );
      orch.initThreadId("t1");

      orch.switchThread(null);

      expect(orch.threadId).toBeUndefined();

      orch.dispose();
    });

    it("switchThread to same value is a no-op", () => {
      const orch = new StreamOrchestrator<TestState>(
        createOptions(),
        accessors
      );
      orch.initThreadId("t1");
      const listener = vi.fn();
      orch.subscribe(listener);
      listener.mockClear();

      orch.switchThread("t1");

      expect(listener).not.toHaveBeenCalled();

      orch.dispose();
    });

    it("switchThread cancels pending queue entries", async () => {
      const orch = new StreamOrchestrator<TestState>(
        createOptions(),
        accessors
      );
      orch.initThreadId("t1");

      orch.pendingRuns.add({ id: "r1", values: null, createdAt: new Date() });
      orch.pendingRuns.add({ id: "r2", values: null, createdAt: new Date() });

      orch.switchThread("t2");

      expect(orch.queueSize).toBe(0);

      await vi.waitFor(() => {
        expect(client.runs.cancel).toHaveBeenCalledTimes(2);
      });

      orch.dispose();
    });
  });

  describe("stop", () => {
    it("calls stream.stop", () => {
      const orch = new StreamOrchestrator<TestState>(
        createOptions(),
        accessors
      );

      const stopSpy = vi
        .spyOn(orch.stream, "stop")
        .mockResolvedValue(undefined);

      orch.stop();

      expect(stopSpy).toHaveBeenCalled();

      orch.dispose();
    });

    it("invokes onStop callback", () => {
      const onStop = vi.fn();
      const orch = new StreamOrchestrator<TestState>(
        createOptions({ onStop }),
        accessors
      );

      vi.spyOn(orch.stream, "stop").mockImplementation(
        async (_values, opts) => {
          opts?.onStop?.({ mutate: vi.fn() });
        }
      );

      orch.stop();

      expect(onStop).toHaveBeenCalled();

      orch.dispose();
    });

    it("reconciles the stream buffer against server state after a cancel", async () => {
      const partialValues: TestState = {
        messages: [{ id: "m1", content: "partial", type: "ai" }],
      };

      let submitSignal: AbortSignal | undefined;
      const mockStream = {
        async *[Symbol.asyncIterator]() {
          yield { event: "values" as const, data: partialValues };
          // Hang until the run is aborted, like a real in-flight fetch would.
          await new Promise<never>((_resolve, reject) => {
            submitSignal?.addEventListener("abort", () => {
              const err = new Error("The operation was aborted");
              err.name = "AbortError";
              reject(err);
            });
          });
        },
      };
      (client.runs.stream as ReturnType<typeof vi.fn>).mockImplementation(
        (
          _threadId: string,
          _assistantId: string,
          payload: { signal: AbortSignal }
        ) => {
          submitSignal = payload.signal;
          return mockStream;
        }
      );

      const orch = new StreamOrchestrator<TestState>(
        createOptions(),
        accessors
      );
      orch.initThreadId("t1");
      await orch.hydrationPromise;

      const submitPromise = orch.submit({ messages: [] });
      await flushMicrotasks();

      // The in-flight chunk is optimistically visible while streaming.
      expect(orch.messages).toEqual(partialValues.messages);

      await orch.stop();
      await flushMicrotasks();

      // The cancelled run was never persisted server-side (mocked
      // `getState` reports empty messages), so the stray buffered chunk
      // must not stay stuck once `stop()` resolves.
      expect(orch.messages).toEqual([]);
      expect(client.threads.getState).toHaveBeenCalledWith("t1");

      await submitPromise;
      orch.dispose();
    });
  });

  describe("joinStream", () => {
    const message = (id: string, type = "human") => ({ id, content: id, type });
    const serve = (values: TestState) => {
      const state = createThreadState(values);
      (client.threads.getState as Mock).mockResolvedValue(state);
      (client.threads.getHistory as Mock).mockResolvedValue([state]);
    };

    it("shows the head read after the run when history is enabled", async () => {
      serve({ messages: [message("h0")] });
      const orch = new StreamOrchestrator<TestState>(
        createOptions({ fetchStateHistory: true }),
        accessors
      );
      orch.initThreadId("t1");
      await vi.waitFor(() => expect(orch.historyData.isLoading).toBe(false));
      const final = { id: "a0", content: "Hello world", type: "ai" };
      serve({ messages: [message("h0"), final] });

      (client.runs.joinStream as Mock).mockImplementationOnce(() =>
        (async function* () {
          yield {
            event: "values",
            data: {
              messages: [
                message("h0"),
                { id: "a0", content: "Hello", type: "ai" },
              ],
            },
          };
        })()
      );
      await orch.joinStream("run-1");

      expect(orch.messages).toEqual([message("h0"), final]);
      orch.dispose();
    });
  });

  describe("thread state after a run", () => {
    type StreamEvents = Array<{ event: string; data: unknown }>;

    const message = (id: string, type = "human") => ({ id, content: id, type });
    const stateWith = (
      values: TestState,
      extra: Record<string, unknown> = {}
    ) => ({ ...createThreadState(values), ...extra });
    const interrupted = () =>
      stateWith(
        { messages: [message("h0")] },
        {
          next: ["review"],
          tasks: [
            {
              id: "task-1",
              name: "review",
              error: null,
              interrupts: [{ id: "int-1", value: "approve?" }],
            },
          ],
        }
      );

    const getState = () => client.threads.getState as Mock;
    const getHistory = () => client.threads.getHistory as Mock;
    const reads = (fetchStateHistory: boolean) =>
      fetchStateHistory ? getHistory() : getState();
    const serve = (state: Record<string, unknown>) => {
      getState().mockResolvedValue(state);
      getHistory().mockResolvedValue([state]);
    };

    const eventsOf = (events: StreamEvents) =>
      (async function* () {
        yield* events;
      })();
    const mockRun = (events: StreamEvents) => {
      (client.runs.stream as Mock).mockImplementationOnce(() =>
        eventsOf(events)
      );
    };
    const mockJoin = (events: StreamEvents) => {
      (client.runs.joinStream as Mock).mockImplementationOnce(() =>
        eventsOf(events)
      );
    };

    const openThread = async (
      options?: Partial<StreamOrchestratorOptions<TestState>>
    ) => {
      const orch = new StreamOrchestrator<TestState>(
        createOptions(options),
        accessors
      );
      orch.activate();
      orch.initThreadId("t1");
      await vi.waitFor(() => expect(orch.historyData.isLoading).toBe(false));
      return orch;
    };

    const answeringRuns = [
      {
        via: "submit",
        run: async (
          orch: StreamOrchestrator<TestState>,
          events: StreamEvents
        ) => {
          mockRun(events);
          await orch.submit({ messages: [] }, { command: { resume: "yes" } });
        },
      },
      {
        via: "joinStream",
        run: async (
          orch: StreamOrchestrator<TestState>,
          events: StreamEvents
        ) => {
          mockJoin(events);
          await orch.joinStream("run-1");
        },
      },
    ];

    it.each(answeringRuns)(
      "a run that answers an interrupt removes it ($via)",
      async ({ run }) => {
        serve(interrupted());
        const orch = await openThread();
        expect(orch.interrupts.map((i) => i.id)).toEqual(["int-1"]);
        const answered = [message("h0"), message("a0", "ai")];
        serve(stateWith({ messages: answered }));

        await run(orch, [{ event: "values", data: { messages: answered } }]);

        expect(orch.interrupts).toEqual([]);
        expect(orch.messages).toEqual(answered);
        orch.dispose();
      }
    );

    it.each(answeringRuns)(
      "a run on a thread with nothing pending reads no state ($via)",
      async ({ run }) => {
        serve(stateWith({ messages: [message("h0")] }));
        const orch = await openThread();

        await run(orch, [
          {
            event: "values",
            data: { messages: [message("h0"), message("a0", "ai")] },
          },
        ]);

        expect(getState()).toHaveBeenCalledTimes(1);
        expect(orch.messages).toEqual([message("h0"), message("a0", "ai")]);
        orch.dispose();
      }
    );

    it.each(answeringRuns)(
      "a run that streamed no values shows the head read after it, in its saved order, and a failed read keeps what streamed ($via)",
      async ({ run }) => {
        const onError = vi.fn();
        serve(stateWith({ messages: [message("h0")] }));
        const orch = await openThread({ onError });
        const streamed = (id: string) => ({
          event: "messages",
          data: [message(id, "ai"), {}],
        });
        serve(
          stateWith({
            messages: [message("h0"), message("a1", "ai"), message("a2", "ai")],
          })
        );

        await run(orch, [streamed("a2"), streamed("a1")]);

        expect(getState()).toHaveBeenCalledTimes(2);
        await vi.waitFor(() =>
          expect(orch.messages.map((m) => m.id)).toEqual(["h0", "a1", "a2"])
        );

        getState().mockRejectedValue(new Error("offline"));
        await run(orch, [streamed("a3")]);

        expect(orch.messages.map((m) => m.id)).toEqual([
          "h0",
          "a1",
          "a2",
          "a3",
        ]);
        expect(orch.error).toBeUndefined();
        expect(onError).not.toHaveBeenCalled();
        orch.dispose();
      }
    );

    it.each(answeringRuns)(
      "a run that streamed no values shows the interrupt its updates sent, also when the read after it fails ($via)",
      async ({ run }) => {
        const onError = vi.fn();
        serve(stateWith({ messages: [message("h0")] }));
        const orch = await openThread({ onError });
        getState().mockRejectedValue(new Error("offline"));

        await run(orch, [
          { event: "messages", data: [message("a1", "ai"), {}] },
          {
            event: "updates",
            data: { __interrupt__: [{ id: "int-1", value: "approve?" }] },
          },
        ]);

        expect(orch.interrupts.map((i) => i.id)).toEqual(["int-1"]);
        expect(orch.messages.map((m) => m.id)).toEqual(["h0", "a1"]);
        expect(onError).not.toHaveBeenCalled();
        orch.dispose();
      }
    );

    it.each([{ fetchStateHistory: false }, { fetchStateHistory: true }])(
      "a failed read after a run puts no error on the thread opened since (fetchStateHistory: $fetchStateHistory)",
      async ({ fetchStateHistory }) => {
        serve(interrupted());
        const orch = await openThread({ fetchStateHistory });
        let failRead!: (error: Error) => void;
        reads(fetchStateHistory).mockReturnValueOnce(
          new Promise((_resolve, reject) => {
            failRead = reject;
          })
        );
        const answered = [message("h0"), message("a0", "ai")];

        mockRun([{ event: "values", data: { messages: answered } }]);
        const run = orch.submit(
          { messages: [] },
          { command: { resume: "yes" } }
        );
        await vi.waitFor(() =>
          expect(reads(fetchStateHistory)).toHaveBeenCalledTimes(2)
        );
        serve(stateWith({ messages: [message("other")] }));
        orch.switchThread("t2");
        await vi.waitFor(() =>
          expect(orch.messages).toEqual([message("other")])
        );
        failRead(new Error("offline"));
        await run;
        await flushMicrotasks();

        expect(orch.threadId).toBe("t2");
        expect(orch.historyData.error).toBeUndefined();
        expect(orch.error).toBeUndefined();
        orch.dispose();
      }
    );

    it.each([{ fetchStateHistory: false }, { fetchStateHistory: true }])(
      "a failed read after a run still finishes the run (fetchStateHistory: $fetchStateHistory)",
      async ({ fetchStateHistory }) => {
        const onFinish = vi.fn(() => {});
        serve(interrupted());
        const orch = await openThread({
          fetchStateHistory,
          onFinish,
          onError: vi.fn(),
        });
        getState().mockRejectedValue(new Error("offline"));
        getHistory().mockRejectedValue(new Error("offline"));
        const answered = [message("h0"), message("a0", "ai")];

        mockRun([{ event: "values", data: { messages: answered } }]);
        await orch.submit({ messages: [] }, { command: { resume: "yes" } });

        expect(onFinish).toHaveBeenCalledTimes(1);
        expect(orch.streamError).toBeUndefined();
        expect(orch.messages).toEqual(answered);
        orch.dispose();
      }
    );

    it.each(answeringRuns)(
      "a failed read after a run reports no error without history ($via)",
      async ({ run }) => {
        const onError = vi.fn();
        serve(interrupted());
        const orch = await openThread({ onError });
        getState().mockRejectedValue(new Error("offline"));

        await run(orch, [
          {
            event: "values",
            data: { messages: [message("h0"), message("a0", "ai")] },
          },
        ]);

        expect(orch.error).toBeUndefined();
        expect(onError).not.toHaveBeenCalled();
        orch.dispose();
      }
    );

    describe("a read after a run that lands once the run is done", () => {
      const chunk = (id: string) => ({
        event: "messages",
        data: [message(id, "ai"), {}],
      });
      const ids = (messages: Array<{ id?: string }>) =>
        messages.map(({ id }) => id);
      const holdRead = () => {
        let resolve!: (state: unknown) => void;
        getState().mockReturnValueOnce(
          new Promise((done) => {
            resolve = done;
          })
        );
        return { resolve };
      };

      it.each(answeringRuns)(
        "ends loading with the run's stream, then shows the head in its saved order ($via)",
        async ({ run }) => {
          serve(stateWith({ messages: [message("h0")] }));
          const orch = await openThread();
          const read = holdRead();

          await run(orch, [chunk("a2"), chunk("a1")]);

          expect(orch.isLoading).toBe(false);
          expect(getState()).toHaveBeenCalledTimes(2);
          expect(ids(orch.messages)).toEqual(["h0", "a2", "a1"]);
          read.resolve(
            stateWith({
              messages: [message("h0"), message("a1", "ai"), message("a2", "ai")],
            })
          );
          await vi.waitFor(() =>
            expect(ids(orch.messages)).toEqual(["h0", "a1", "a2"])
          );
          expect(orch.streamValues).toBeNull();
          orch.dispose();
        }
      );

      it.each(answeringRuns)(
        "keeps loading until the read lands when the head shown has an interrupt, which never shows again ($via)",
        async ({ run }) => {
          serve(interrupted());
          const orch = await openThread();
          const read = holdRead();

          const running = run(orch, [chunk("a1")]);
          await vi.waitFor(() => expect(getState()).toHaveBeenCalledTimes(2));
          expect(orch.isLoading).toBe(true);
          expect(orch.interrupts).toEqual([]);
          read.resolve(stateWith({ messages: [message("h0"), message("a1", "ai")] }));
          await running;

          expect(orch.isLoading).toBe(false);
          expect(orch.interrupts).toEqual([]);
          orch.dispose();
        }
      );

      it.each(answeringRuns)(
        "shows an interrupt the run streamed as soon as its stream ends ($via)",
        async ({ run }) => {
          serve(stateWith({ messages: [message("h0")] }));
          const orch = await openThread();
          holdRead();

          await run(orch, [
            chunk("a1"),
            {
              event: "updates",
              data: { __interrupt__: [{ id: "int-2", value: "ok?" }] },
            },
          ]);

          expect(orch.isLoading).toBe(false);
          expect(orch.interrupts.map((i) => i.id)).toEqual(["int-2"]);
          orch.dispose();
        }
      );

      it.each(answeringRuns)(
        "shows a breakpoint only the head has once the read lands ($via)",
        async ({ run }) => {
          serve(stateWith({ messages: [message("h0")] }));
          const orch = await openThread();
          const read = holdRead();

          await run(orch, [chunk("a1")]);
          expect(orch.interrupts).toEqual([]);
          read.resolve(
            stateWith(
              { messages: [message("h0"), message("a1", "ai")] },
              { next: ["review"] }
            )
          );

          await vi.waitFor(() =>
            expect(orch.interrupts).toEqual([{ when: "breakpoint" }])
          );
          orch.dispose();
        }
      );

      it("leaves the next run's state alone when it lands after that run's own read", async () => {
        serve(stateWith({ messages: [message("h0")] }));
        const orch = await openThread();
        const first = holdRead();
        mockRun([chunk("a1")]);
        await orch.submit({ messages: [message("h1")] });

        const latest = [
          message("h0"),
          message("h1"),
          message("a1", "ai"),
          message("h2"),
          message("a2", "ai"),
        ];
        serve(stateWith({ messages: latest }));
        mockRun([chunk("a2")]);
        await orch.submit({ messages: [message("h2")] });
        await vi.waitFor(() => expect(orch.streamValues).toBeNull());
        first.resolve(stateWith({ messages: latest.slice(0, 3) }));
        await flushMicrotasks();

        expect(orch.messages).toEqual(latest);
        expect(orch.historyData.data?.[0]?.values.messages).toEqual(latest);
        orch.dispose();
      });

      it("keeps what a stop changed while it was in flight", async () => {
        serve(stateWith({ messages: [message("h0")] }));
        const orch = await openThread({
          onStop: ({ mutate }) => mutate({ count: 1 }),
        });
        const read = holdRead();
        mockRun([chunk("a1")]);
        await orch.submit({ messages: [message("h1")] });

        await orch.stop();
        read.resolve(
          stateWith({ messages: [message("h0"), message("h1"), message("a1", "ai")] })
        );
        await flushMicrotasks();

        expect(orch.values).toMatchObject({ count: 1 });
        orch.dispose();
      });

      it("starts a run that an onFinish taking no state queued once it lands, without the interrupt the run before it streamed", async () => {
        serve(stateWith({ messages: [message("h0")] }));
        let queuedOnce = false;
        const orch: StreamOrchestrator<TestState> = await openThread({
          queue: "local",
          onFinish: () => {
            if (queuedOnce) return;
            queuedOnce = true;
            void orch.submit({ messages: [message("h2")] });
          },
        });
        const read = holdRead();
        mockRun([
          chunk("a1"),
          {
            event: "updates",
            data: { __interrupt__: [{ id: "int-1", value: "ok?" }] },
          },
        ]);
        let interruptsAtStart: unknown;
        (client.runs.stream as Mock).mockImplementationOnce(() => {
          interruptsAtStart = orch.interrupts.map((i) => i.id);
          return eventsOf([]);
        });

        const first = orch.submit({ messages: [message("h1")] });
        await vi.waitFor(() => expect(getState()).toHaveBeenCalledTimes(2));
        await flushMicrotasks();
        expect(orch.isLoading).toBe(true);
        expect(client.runs.stream).toHaveBeenCalledOnce();
        read.resolve(
          stateWith(
            { messages: [message("h0"), message("h1"), message("a1", "ai")] },
            {
              next: ["review"],
              tasks: [
                {
                  id: "task-1",
                  name: "review",
                  error: null,
                  interrupts: [{ id: "int-1", value: "ok?" }],
                },
              ],
            }
          )
        );
        await first;

        await vi.waitFor(() =>
          expect(client.runs.stream).toHaveBeenCalledTimes(2)
        );
        expect(interruptsAtStart).toEqual([]);
        orch.dispose();
      });

      it("keeps what a stop called from onRunEnd changed", async () => {
        serve(stateWith({ messages: [message("h0")] }));
        const stops: Array<Promise<void>> = [];
        const orch: StreamOrchestrator<TestState> = await openThread({
          onStop: ({ mutate }) => mutate({ count: 1 }),
          onRunEnd: () => {
            stops.push(orch.stop());
          },
        });
        const read = holdRead();
        mockJoin([chunk("a1"), { event: "end", data: { status: "success" } }]);

        await orch.joinStream("run-1");
        await Promise.all(stops);
        read.resolve(stateWith({ messages: [message("h0"), message("a1", "ai")] }));
        await flushMicrotasks();

        expect(stops).toHaveLength(1);
        expect(orch.values).toMatchObject({ count: 1 });
        orch.dispose();
      });

      it("starts a run queued here once it lands, without the interrupt the run before it streamed", async () => {
        serve(stateWith({ messages: [message("h0")] }));
        const orch = await openThread({ queue: "local" });
        let endFirst!: () => void;
        (client.runs.stream as Mock).mockImplementationOnce(() =>
          (async function* () {
            yield chunk("a1");
            yield {
              event: "updates",
              data: { __interrupt__: [{ id: "int-1", value: "ok?" }] },
            };
            await new Promise<void>((done) => {
              endFirst = done;
            });
          })()
        );
        let interruptsAtStart: unknown;
        (client.runs.stream as Mock).mockImplementationOnce(() => {
          interruptsAtStart = orch.interrupts.map((i) => i.id);
          return eventsOf([]);
        });
        const first = orch.submit({ messages: [message("h1")] });
        await vi.waitFor(() =>
          expect(orch.interrupts.map((i) => i.id)).toEqual(["int-1"])
        );
        await orch.submit({ messages: [message("h2")] });
        expect(orch.queueSize).toBe(1);
        const read = holdRead();

        endFirst();
        await vi.waitFor(() => expect(getState()).toHaveBeenCalledTimes(2));
        await flushMicrotasks();
        expect(orch.isLoading).toBe(true);
        expect(client.runs.stream).toHaveBeenCalledOnce();
        read.resolve(
          stateWith(
            { messages: [message("h0"), message("h1"), message("a1", "ai")] },
            {
              next: ["review"],
              tasks: [
                {
                  id: "task-1",
                  name: "review",
                  error: null,
                  interrupts: [{ id: "int-1", value: "ok?" }],
                },
              ],
            }
          )
        );
        await first;

        await vi.waitFor(() =>
          expect(client.runs.stream).toHaveBeenCalledTimes(2)
        );
        expect(interruptsAtStart).toEqual([]);
        orch.dispose();
      });

      it("shows the thread switched to meanwhile, and still fills the cache of the thread it read", async () => {
        const threadCache = new ThreadCache();
        serve(stateWith({ messages: [message("h0")] }));
        const orch = await openThread({ threadCache });
        const read = holdRead();
        mockRun([chunk("a1")]);
        await orch.submit({ messages: [message("h1")] });

        serve(stateWith({ messages: [message("other")] }));
        orch.switchThread("t2");
        await vi.waitFor(() =>
          expect(orch.messages).toEqual([message("other")])
        );
        const after = [message("h0"), message("h1"), message("a1", "ai")];
        read.resolve(stateWith({ messages: after }));
        await flushMicrotasks();

        expect(orch.messages).toEqual([message("other")]);
        const reopened = new StreamOrchestrator<TestState>(
          createOptions({ threadCache }),
          accessors
        );
        reopened.initThreadId("t1");
        expect(reopened.messages).toEqual(after);
        reopened.dispose();
        orch.dispose();
      });

      it.each([
        { read: "lands", head: { count: 2 }, rest: { count: 2 } },
        { read: "fails", head: undefined, rest: {} },
      ])(
        "shows the input's keys the head holds when it $read, after a run that sent no values",
        async ({ head, rest }) => {
          serve(stateWith({ messages: [message("h0")] }));
          const orch = await openThread();
          if (head == null) getState().mockRejectedValueOnce(new Error("offline"));
          else {
            getState().mockResolvedValueOnce(
              stateWith({ messages: [message("h0"), message("h1")], ...head })
            );
          }
          mockRun([chunk("a1")]);

          await orch.submit({ messages: [message("h1")], count: 2 });
          await flushMicrotasks();

          const { messages: _messages, ...shown } = orch.values;
          expect(shown).toStrictEqual(rest);
          orch.dispose();
        }
      );

      it.each(answeringRuns)(
        "still reads the head when an onFinish that takes no state throws, and the run ends as an error ($via)",
        async ({ run }) => {
          const onError = vi.fn();
          serve(interrupted());
          const orch = await openThread({
            onFinish: () => {
              throw new Error("app bug");
            },
            onError,
          });
          serve(stateWith({ messages: [message("h0"), message("a1", "ai")] }));

          await run(orch, [chunk("a1")]);
          await vi.waitFor(() => expect(getState()).toHaveBeenCalledTimes(2));
          await flushMicrotasks();

          expect(orch.interrupts).toEqual([]);
          expect(onError.mock.calls[0]?.[0]).toMatchObject({
            message: "app bug",
          });
          orch.dispose();
        }
      );

      it("keeps what the run streamed when the read finds no state", async () => {
        serve(stateWith({ messages: [message("h0")] }));
        const orch = await openThread();
        const read = holdRead();
        mockRun([chunk("a1")]);
        await orch.submit({ messages: [message("h1")] });

        read.resolve(stateWith({ messages: [] }, { checkpoint: null }));
        await vi.waitFor(() => expect(orch.historyData.data).toEqual([]));

        expect(ids(orch.messages)).toEqual(["h0", "h1", "a1"]);
        orch.dispose();
      });

      it("calls an onFinish that takes no state when the stream ends, before onRunEnd and without the head", async () => {
        const onFinish = vi.fn(() => {});
        const onRunEnd = vi.fn();
        serve(stateWith({ messages: [message("h0")] }));
        const orch = await openThread({ onFinish, onRunEnd });
        holdRead();
        mockJoin([chunk("a1"), { event: "end", data: { status: "success" } }]);

        await orch.joinStream("run-1");
        await vi.waitFor(() => expect(onRunEnd).toHaveBeenCalledOnce());

        expect(onFinish).toHaveBeenCalledExactlyOnceWith(undefined, {
          thread_id: "t1",
          run_id: "run-1",
        });
        expect(onFinish.mock.invocationCallOrder[0]).toBeLessThan(
          onRunEnd.mock.invocationCallOrder[0]
        );
        orch.dispose();
      });

      it("waits for the head to call an onFinish that takes the state", async () => {
        const finished: unknown[] = [];
        serve(stateWith({ messages: [message("h0")] }));
        const orch = await openThread({
          onFinish: (state) => {
            finished.push(state);
          },
        });
        const read = holdRead();
        mockJoin([chunk("a1")]);

        const joined = orch.joinStream("run-1");
        await vi.waitFor(() => expect(getState()).toHaveBeenCalledTimes(2));
        expect(orch.isLoading).toBe(true);
        const head = stateWith({ messages: [message("h0"), message("a1", "ai")] });
        read.resolve(head);
        await joined;

        expect(finished).toEqual([head]);
        orch.dispose();
      });

      it("ends a subagent whose result only the head holds once it lands", async () => {
        const open = createSubagentStateValues();
        open.messages.pop();
        serve(stateWith(open));
        const orch = await openThread({ filterSubagentMessages: true });
        orch.reconstructSubagentsIfNeeded();
        const read = holdRead();
        mockJoin([chunk("a1")]);

        await orch.joinStream("run-1");
        orch.reconstructSubagentsIfNeeded();
        expect(orch.getSubagent("task-1")).toMatchObject({ status: "running" });
        read.resolve(stateWith(createSubagentStateValues()));

        await vi.waitFor(() =>
          expect(orch.getSubagent("task-1")).toMatchObject({
            status: "complete",
          })
        );
        orch.dispose();
      });
    });
  });

  describe("thread state after stop", () => {
    type StreamEvents = Array<{ event: string; data: unknown }>;

    const message = (id: string, type = "human") => ({ id, content: id, type });
    const stateWith = (
      values: TestState,
      extra: Record<string, unknown> = {}
    ) => ({ ...createThreadState(values), ...extra });
    const interrupted = () =>
      stateWith(
        { messages: [message("h0")] },
        {
          next: ["review"],
          tasks: [
            {
              id: "task-1",
              name: "review",
              error: null,
              interrupts: [{ id: "int-1", value: "approve?" }],
            },
          ],
        }
      );
    const cancelledRun = () =>
      stateWith(
        { messages: [message("h0")] },
        {
          next: ["agent"],
          tasks: [
            {
              id: "task-2",
              name: "agent",
              error: "CancelledError()",
              interrupts: [],
            },
          ],
        }
      );

    const getState = () => client.threads.getState as Mock;
    const getHistory = () => client.threads.getHistory as Mock;
    const reads = (fetchStateHistory: boolean) =>
      fetchStateHistory ? getHistory() : getState();
    const serve = (state: Record<string, unknown>) => {
      getState().mockResolvedValue(state);
      getHistory().mockResolvedValue([state]);
    };
    const deferRead = (fetchStateHistory: boolean) => {
      let resolve!: (value: unknown) => void;
      const read = new Promise((r) => {
        resolve = r;
      });
      reads(fetchStateHistory).mockReturnValueOnce(read);
      return (state: ReturnType<typeof stateWith>) =>
        resolve(fetchStateHistory ? [state] : state);
    };

    const streamOf = (
      events: StreamEvents,
      signal: AbortSignal,
      hang: boolean
    ) => ({
      async *[Symbol.asyncIterator]() {
        yield* events;
        if (!hang) return;
        await new Promise<never>((_resolve, reject) => {
          const abort = () =>
            reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
          if (signal.aborted) abort();
          else signal.addEventListener("abort", abort);
        });
      },
    });
    const mockRun = (events: StreamEvents, { hang = false } = {}) => {
      (client.runs.stream as Mock).mockImplementationOnce(
        (
          _threadId: string,
          _assistantId: string,
          payload: { signal: AbortSignal }
        ) => streamOf(events, payload.signal, hang)
      );
    };
    const mockJoin = (events: StreamEvents, { hang = false } = {}) => {
      (client.runs.joinStream as Mock).mockImplementationOnce(
        (_threadId: string, _runId: string, payload: { signal: AbortSignal }) =>
          streamOf(events, payload.signal, hang)
      );
    };

    const openThread = async (
      options?: Partial<AnyStreamOptions<TestState>>,
      threadId: string | undefined = "t1"
    ) => {
      const orch = new StreamOrchestrator<TestState>(
        createOptions(options),
        accessors
      );
      orch.activate();
      orch.initThreadId(threadId);
      await vi.waitFor(() => expect(orch.historyData.isLoading).toBe(false));
      return orch;
    };

    it.each([
      {
        label: "an existing thread",
        threadId: "t1",
        opened: [message("h0"), message("a0", "ai")],
      },
      { label: "a new chat", threadId: undefined, opened: [] },
    ])(
      "stop keeps the turns of this session on $label",
      async ({ threadId, opened }) => {
        const saved = [
          ...opened,
          message("h1"),
          message("a1", "ai"),
          message("h2"),
        ];
        serve(stateWith({ messages: opened }));
        const orch = await openThread({}, threadId);
        serve(stateWith({ messages: saved }));

        mockRun([{ event: "values", data: { messages: saved.slice(0, -1) } }]);
        await orch.submit({ messages: [] });
        mockRun(
          [
            {
              event: "values",
              data: { messages: [...saved, message("a2", "ai")] },
            },
          ],
          { hang: true }
        );
        const running = orch.submit({ messages: [] });
        await flushMicrotasks();
        await orch.stop();

        expect(orch.messages).toEqual(saved);
        await running;
        orch.dispose();
      }
    );

    it.each([{ fetchStateHistory: false }, { fetchStateHistory: true }])(
      "stop keeps an input the server didn't save until the next run, and drops the reply it cut off (fetchStateHistory: $fetchStateHistory)",
      async ({ fetchStateHistory }) => {
        const ids = () => orch.messages.map(({ id }) => id);
        serve(stateWith({ messages: [message("h0")] }));
        const orch = await openThread({ fetchStateHistory });

        mockRun(
          [{ event: "messages", data: [{ ...message("a1", "ai"), content: "Hel" }, {}] }],
          { hang: true }
        );
        const running = orch.submit({ messages: [message("h1")] });
        await vi.waitFor(() => expect(ids()).toEqual(["h0", "h1", "a1"]));
        await orch.stop();

        expect(ids()).toEqual(["h0", "h1"]);
        await running;
        const next = [message("h0"), message("h2")];
        serve(stateWith({ messages: next }));
        mockRun([{ event: "values", data: { messages: next } }]);
        await orch.submit({ messages: [message("h2")] });

        expect(orch.messages).toEqual(next);
        orch.dispose();
      }
    );

    it.each([{ fetchStateHistory: false }, { fetchStateHistory: true }])(
      "stop shows no error or breakpoint from the cancel (fetchStateHistory: $fetchStateHistory)",
      async ({ fetchStateHistory }) => {
        serve(interrupted());
        const orch = await openThread({ fetchStateHistory });
        serve(cancelledRun());

        mockRun([], { hang: true });
        const running = orch.submit(
          { messages: [] },
          { command: { resume: "yes" } }
        );
        await flushMicrotasks();
        await orch.stop();

        expect(orch.interrupts).toEqual([]);
        expect(orch.error).toBeUndefined();
        expect(orch.messages).toEqual([message("h0")]);
        await running;
        orch.dispose();
      }
    );

    it.each([{ fetchStateHistory: false }, { fetchStateHistory: true }])(
      "stop applies onStop edits to the state read after it (fetchStateHistory: $fetchStateHistory)",
      async ({ fetchStateHistory }) => {
        serve(stateWith({ messages: [message("h0")] }));
        const orch = await openThread({
          fetchStateHistory,
          onStop: ({ mutate }) =>
            mutate((prev) => ({ ...prev, count: (prev.count ?? 0) + 1 })),
        });
        const saved = [message("h0"), message("h1")];
        serve(stateWith({ messages: saved }));

        mockRun([{ event: "values", data: { messages: saved } }], {
          hang: true,
        });
        const running = orch.submit({ messages: [] });
        await flushMicrotasks();
        await orch.stop();

        expect(orch.values).toEqual({ messages: saved, count: 1 });
        await running;
        orch.dispose();
      }
    );

    it("a failed read after stop keeps the screen and shows no error", async () => {
      const onError = vi.fn();
      serve(stateWith({ messages: [message("h0")] }));
      const orch = await openThread({ onError });
      getState().mockRejectedValue(new Error("offline"));

      const streamed = [message("h0"), message("h1")];
      mockRun([{ event: "values", data: { messages: streamed } }], {
        hang: true,
      });
      const running = orch.submit({ messages: [] });
      await flushMicrotasks();
      await orch.stop();

      expect(orch.messages).toEqual(streamed);
      expect(orch.error).toBeUndefined();
      expect(onError).not.toHaveBeenCalled();
      await running;
      orch.dispose();
    });

    it.each([{ fetchStateHistory: false }, { fetchStateHistory: true }])(
      "a thread switch during the read after stop drops the read (fetchStateHistory: $fetchStateHistory)",
      async ({ fetchStateHistory }) => {
        serve(stateWith({ messages: [message("h0")] }));
        const orch = await openThread({ fetchStateHistory });
        const finishRead = deferRead(fetchStateHistory);

        mockRun([{ event: "values", data: { messages: [message("h0")] } }], {
          hang: true,
        });
        const running = orch.submit({ messages: [] });
        await flushMicrotasks();
        const stopping = orch.stop();
        await flushMicrotasks();
        orch.switchThread(null);
        finishRead(stateWith({ messages: [message("h0"), message("h1")] }));
        await stopping;

        expect(orch.messages).toEqual([]);
        expect(orch.historyData.data).toBeUndefined();
        await running;
        orch.dispose();
      }
    );

    it.each([
      { fetchStateHistory: false, multitaskStrategy: undefined },
      { fetchStateHistory: true, multitaskStrategy: undefined },
      { fetchStateHistory: false, multitaskStrategy: "interrupt" as const },
    ])(
      "stop does not overwrite a run queued before it (fetchStateHistory: $fetchStateHistory, multitaskStrategy: $multitaskStrategy)",
      async ({ fetchStateHistory, multitaskStrategy }) => {
        serve(stateWith({ messages: [message("h0")] }));
        const orch = await openThread({ fetchStateHistory });
        const finishRead = deferRead(fetchStateHistory);

        mockRun(
          [
            {
              event: "values",
              data: { messages: [message("h0"), message("h1")] },
            },
          ],
          { hang: true }
        );
        const running = orch.submit({ messages: [] });
        await flushMicrotasks();
        const queued = [message("h0"), message("h2")];
        mockRun([{ event: "values", data: { messages: queued } }], {
          hang: true,
        });
        mockJoin([{ event: "values", data: { messages: queued } }], {
          hang: true,
        });
        void orch.submit({ messages: [] }, { multitaskStrategy });
        await flushMicrotasks();
        const stopping = orch.stop();
        await vi.waitFor(() => expect(orch.messages).toEqual(queued));
        finishRead(stateWith({ messages: [message("h0"), message("h1")] }));
        await stopping;

        expect(orch.messages).toEqual(queued);
        orch.dispose();
        await running;
      }
    );

    it("stop does not overwrite a run that starts and ends during the read", async () => {
      serve(stateWith({ messages: [message("h0")] }));
      const orch = await openThread();
      const finishRead = deferRead(false);

      mockRun([{ event: "values", data: { messages: [message("h0")] } }], {
        hang: true,
      });
      const running = orch.submit({ messages: [] });
      await flushMicrotasks();
      const stopping = orch.stop();
      await running;
      const next = [message("h0"), message("h-next")];
      mockRun([{ event: "values", data: { messages: next } }]);
      await orch.submit({ messages: [] });
      finishRead(stateWith({ messages: [message("h0")] }));
      await stopping;

      expect(orch.messages).toEqual(next);
      orch.dispose();
    });

    it("dispose during a run reads no state", async () => {
      serve(stateWith({ messages: [message("h0")] }));
      const orch = await openThread();

      mockRun([{ event: "values", data: { messages: [message("h0")] } }], {
        hang: true,
      });
      const running = orch.submit({ messages: [] });
      await flushMicrotasks();
      orch.dispose();
      await running;
      await flushMicrotasks();

      expect(getState()).toHaveBeenCalledTimes(1);
    });
  });

  describe("auto-reconnect", () => {
    it("shouldReconnect is false without reconnectOnMount", () => {
      const orch = new StreamOrchestrator<TestState>(
        createOptions(),
        accessors
      );

      expect(orch.shouldReconnect).toBe(false);

      orch.dispose();
    });

    it("tryReconnect returns false when no storage", () => {
      const orch = new StreamOrchestrator<TestState>(
        createOptions(),
        accessors
      );

      expect(orch.tryReconnect()).toBe(false);

      orch.dispose();
    });
  });

  describe("joinStream of a live run", () => {
    function createControlledStream() {
      let release!: () => void;
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      return {
        release,
        stream: {
          async *[Symbol.asyncIterator]() {
            yield { event: "values" as const, data: { messages: [] } };
            await released;
          },
        },
      };
    }

    function createAbortableStream(signal: AbortSignal) {
      return {
        async *[Symbol.asyncIterator]() {
          yield { event: "values" as const, data: { messages: [] } };
          await new Promise<never>((_resolve, reject) => {
            const abort = () => {
              const err = new Error("The operation was aborted");
              err.name = "AbortError";
              reject(err);
            };
            if (signal.aborted) abort();
            else signal.addEventListener("abort", abort);
          });
        },
      };
    }

    function trackLoadingStarts(orch: StreamOrchestrator<TestState>) {
      const starts = { count: 0 };
      let wasLoading = orch.isLoading;
      orch.subscribe(() => {
        if (orch.isLoading && !wasLoading) starts.count += 1;
        wasLoading = orch.isLoading;
      });
      return starts;
    }

    it("does not rejoin a run already joined by reconnect", async () => {
      const { stream, release } = createControlledStream();
      (client.runs.joinStream as ReturnType<typeof vi.fn>).mockReturnValue(
        stream
      );
      const storage = {
        getItem: vi.fn().mockReturnValue("run-1"),
        setItem: vi.fn(),
        removeItem: vi.fn(),
      };
      // Run metadata storage is only resolved in a browser.
      vi.stubGlobal("window", {});

      const orch = new StreamOrchestrator<TestState>(
        createOptions({ reconnectOnMount: () => storage }),
        accessors
      );
      orch.initThreadId("t1");
      const loadingStarts = trackLoadingStarts(orch);

      expect(orch.tryReconnect()).toBe(true);
      await vi.waitFor(() => expect(orch.isLoading).toBe(true));

      const secondJoin = orch.joinStream("run-1");
      release();
      await secondJoin;
      await vi.waitFor(() => expect(orch.isLoading).toBe(false));
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(client.runs.joinStream).toHaveBeenCalledTimes(1);
      expect(orch.isLoading).toBe(false);
      expect(loadingStarts.count).toBe(1);

      orch.dispose();
      vi.unstubAllGlobals();
    });

    it("does not join the run it is streaming from its own submit", async () => {
      const { stream, release } = createControlledStream();
      (client.runs.stream as ReturnType<typeof vi.fn>).mockImplementation(
        (
          _threadId: string,
          _assistantId: string,
          payload: { onRunCreated?: (params: { run_id: string }) => void }
        ) => {
          payload.onRunCreated?.({ run_id: "run-1" });
          return stream;
        }
      );

      const orch = new StreamOrchestrator<TestState>(
        createOptions(),
        accessors
      );
      orch.initThreadId("t1");
      const loadingStarts = trackLoadingStarts(orch);

      const submitted = orch.submit({ messages: [] });
      await vi.waitFor(() => expect(client.runs.stream).toHaveBeenCalled());

      const join = orch.joinStream("run-1");
      release();
      await Promise.all([submitted, join]);
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(client.runs.joinStream).not.toHaveBeenCalled();
      expect(orch.isLoading).toBe(false);
      expect(loadingStarts.count).toBe(1);

      orch.dispose();
    });

    it("still joins a different run after the current one", async () => {
      const first = createControlledStream();
      const second = createControlledStream();
      (client.runs.joinStream as ReturnType<typeof vi.fn>)
        .mockReturnValueOnce(first.stream)
        .mockReturnValueOnce(second.stream);

      const orch = new StreamOrchestrator<TestState>(
        createOptions(),
        accessors
      );
      orch.initThreadId("t1");

      const joinFirst = orch.joinStream("run-1");
      const joinSecond = orch.joinStream("run-2");
      first.release();
      second.release();
      await Promise.all([joinFirst, joinSecond]);

      expect(client.runs.joinStream).toHaveBeenCalledTimes(2);
      expect(client.runs.joinStream).toHaveBeenNthCalledWith(
        2,
        "t1",
        "run-2",
        expect.anything()
      );

      orch.dispose();
    });

    it("joins a run again right after stop() aborted its stream", async () => {
      const rejoined = createControlledStream();
      (client.runs.joinStream as ReturnType<typeof vi.fn>)
        .mockImplementationOnce(
          (
            _threadId: string,
            _runId: string,
            payload: { signal: AbortSignal }
          ) => createAbortableStream(payload.signal)
        )
        .mockReturnValueOnce(rejoined.stream);

      const orch = new StreamOrchestrator<TestState>(
        createOptions(),
        accessors
      );
      orch.initThreadId("t1");

      void orch.joinStream("run-1");
      await vi.waitFor(() => expect(orch.isLoading).toBe(true));
      void orch.stop();
      const rejoin = orch.joinStream("run-1");
      await vi.waitFor(() =>
        expect(client.runs.joinStream).toHaveBeenCalledTimes(2)
      );

      const thirdJoin = orch.joinStream("run-1");
      rejoined.release();
      await Promise.all([rejoin, thirdJoin]);
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(client.runs.joinStream).toHaveBeenCalledTimes(2);

      orch.dispose();
    });
  });

  describe("stream mode tracking", () => {
    it("trackStreamMode adds unique modes", () => {
      const orch = new StreamOrchestrator<TestState>(
        createOptions(),
        accessors
      );

      orch.trackStreamMode("messages-tuple");
      orch.trackStreamMode("messages-tuple");
      orch.trackStreamMode("values");

      // No public accessor for trackedStreamModes, but we verify
      // it doesn't throw and toolCalls accessor adds modes
      expect(orch.toolCalls).toBeDefined();

      orch.dispose();
    });
  });

  describe("dispose", () => {
    it("stops notifications after dispose", () => {
      const orch = new StreamOrchestrator<TestState>(
        createOptions(),
        accessors
      );
      const listener = vi.fn();
      orch.subscribe(listener);
      listener.mockClear();

      orch.dispose();

      // Modifying state after dispose should not notify
      orch.setBranch("new-branch");
      // setBranch checks equality first, but the notify inside won't fire
      // because dispose sets #disposed = true
      expect(listener).not.toHaveBeenCalled();
    });
  });

  describe("subagents", () => {
    it("returns empty subagents initially", () => {
      const orch = new StreamOrchestrator<TestState>(
        createOptions(),
        accessors
      );

      expect(orch.subagents.size).toBe(0);
      expect(orch.activeSubagents).toHaveLength(0);

      orch.dispose();
    });

    it("getSubagent returns undefined for unknown id", () => {
      const orch = new StreamOrchestrator<TestState>(
        createOptions(),
        accessors
      );

      expect(orch.getSubagent("unknown")).toBeUndefined();

      orch.dispose();
    });

    it("getSubagentsByType returns empty array", () => {
      const orch = new StreamOrchestrator<TestState>(
        createOptions(),
        accessors
      );

      expect(orch.getSubagentsByType("researcher")).toEqual([]);

      orch.dispose();
    });

    it("getSubagentsByMessage returns empty array", () => {
      const orch = new StreamOrchestrator<TestState>(
        createOptions(),
        accessors
      );

      expect(orch.getSubagentsByMessage("msg-1")).toEqual([]);

      orch.dispose();
    });

    it("reconstructSubagentsIfNeeded returns null when conditions not met", () => {
      const orch = new StreamOrchestrator<TestState>(
        createOptions(),
        accessors
      );

      expect(orch.reconstructSubagentsIfNeeded()).toBeNull();

      orch.dispose();
    });

    it("does not fetch subagent history when fetchStateHistory is false", async () => {
      const values = createSubagentStateValues();
      (client.threads.getState as ReturnType<typeof vi.fn>).mockResolvedValue(
        createThreadState(values)
      );

      const orch = new StreamOrchestrator<TestState>(
        createOptions({
          fetchStateHistory: false,
          filterSubagentMessages: true,
        }),
        accessors
      );

      orch.initThreadId("t1");

      await vi.waitFor(() => {
        expect(orch.historyData.isLoading).toBe(false);
      });

      expect(orch.reconstructSubagentsIfNeeded()).toBeNull();
      expect(orch.subagents.size).toBe(1);
      expect(client.threads.getHistory).not.toHaveBeenCalled();

      orch.dispose();
    });

    it("uses fetchStateHistory limit for subagent history discovery", async () => {
      const values = createSubagentStateValues();
      (client.threads.getHistory as ReturnType<typeof vi.fn>).mockResolvedValue(
        [createThreadState(values)]
      );

      const orch = new StreamOrchestrator<TestState>(
        createOptions({
          fetchStateHistory: { limit: 2 },
          filterSubagentMessages: true,
        }),
        accessors
      );

      orch.initThreadId("t1");

      await vi.waitFor(() => {
        expect(orch.historyData.isLoading).toBe(false);
      });

      (client.threads.getHistory as ReturnType<typeof vi.fn>).mockClear();

      const controller = orch.reconstructSubagentsIfNeeded();

      await vi.waitFor(() => {
        expect(client.threads.getHistory).toHaveBeenCalledWith(
          "t1",
          expect.objectContaining({ limit: 2 })
        );
      });

      controller?.abort();
      orch.dispose();
    });

    describe("a thread read again", () => {
      const secondTask = [
        {
          id: "m4",
          content: "",
          type: "ai",
          tool_calls: [
            {
              id: "task-2",
              name: "task",
              type: "tool_call",
              args: { description: "Compare prices", subagent_type: "researcher" },
            },
          ],
        },
        { id: "m5", content: "compared", type: "tool", name: "task", tool_call_id: "task-2" },
      ];

      async function loaded(values: TestState) {
        (client.threads.getState as Mock).mockResolvedValue(createThreadState(values));
        const orch = new StreamOrchestrator<TestState>(
          createOptions({ fetchStateHistory: false, filterSubagentMessages: true }),
          accessors
        );
        orch.initThreadId("t1");
        await orch.hydrationPromise;
        orch.reconstructSubagentsIfNeeded();
        return orch;
      }

      async function readAgain(orch: StreamOrchestrator<TestState>, values: TestState) {
        (client.threads.getState as Mock).mockResolvedValue(createThreadState(values));
        await orch.hydrate();
        orch.reconstructSubagentsIfNeeded();
      }

      it("ends an open subagent whose result the thread now holds", async () => {
        const open = createSubagentStateValues();
        open.messages.pop();
        const orch = await loaded(open);
        expect(orch.getSubagent("task-1")).toMatchObject({ status: "running", result: null });

        const answered = createSubagentStateValues();
        answered.messages[2].artifact = { checkpoint_ns: "tools:stamped" };
        await readAgain(orch, answered);

        expect(orch.getSubagent("task-1")).toMatchObject({
          status: "complete",
          result: "completed",
          error: null,
          namespace: ["tools:stamped"],
          completedAt: expect.any(Date),
        });
        expect(orch.activeSubagents).toHaveLength(0);
        orch.dispose();
      });

      it("ends an open subagent with the error its tool message holds", async () => {
        const open = createSubagentStateValues();
        open.messages.pop();
        const orch = await loaded(open);

        const failed = createSubagentStateValues();
        Object.assign(failed.messages[2], { content: "boom", status: "error" });
        await readAgain(orch, failed);

        expect(orch.getSubagent("task-1")).toMatchObject({
          status: "error",
          result: null,
          error: "boom",
          completedAt: expect.any(Date),
        });
        orch.dispose();
      });

      it("lists the subagents of a turn run elsewhere next to the ones it has", async () => {
        const orch = await loaded(createSubagentStateValues());
        expect([...orch.subagents.keys()]).toEqual(["task-1"]);
        const first = orch.getSubagent("task-1");

        const values = createSubagentStateValues();
        values.messages.push(...secondTask);
        await readAgain(orch, values);

        expect([...orch.subagents.keys()]).toEqual(["task-1", "task-2"]);
        expect(orch.getSubagent("task-2")).toMatchObject({ status: "complete", result: "compared" });
        expect(orch.getSubagent("task-1")?.completedAt).toBe(first?.completedAt);
        orch.dispose();
      });
    });
  });

  describe("getMessagesMetadata", () => {
    it("returns undefined when no metadata available", () => {
      const orch = new StreamOrchestrator<TestState>(
        createOptions(),
        accessors
      );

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
});

describe("StreamOrchestrator.joinStream", () => {
  it("replays the run only when it joins from the first event", async () => {
    const orch = new StreamOrchestrator<TestState>(
      createOptions(),
      createAccessors(createMockClient())
    );
    orch.setThreadId("t1");
    const start = vi.spyOn(orch.stream, "start").mockResolvedValue();

    await orch.joinStream("run-1");
    await orch.joinStream("run-1", "5");

    expect(start.mock.calls.map((call) => call[1].isReplaying)).toEqual([
      true,
      false,
    ]);
    orch.dispose();
  });
});

describe("StreamOrchestrator runs", () => {
  type RunEvent = { event: string; data: unknown };
  type RunsStreamPayload = {
    signal: AbortSignal;
    onRunCreated?: (run: { run_id: string }) => void;
  };

  let client: Client;

  beforeEach(() => {
    client = createMockClient();
  });

  function orchestrator(
    options?: Partial<StreamOrchestratorOptions<TestState>>,
    on: Client = client
  ) {
    const orch = new StreamOrchestrator<TestState>(
      createOptions(options),
      createAccessors(on)
    );
    orch.activate();
    return orch;
  }

  function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => {
      resolve = done;
    });
    return { promise, resolve };
  }

  function openUntil(signal: AbortSignal, ended?: Promise<void>) {
    return new Promise<void>((resolve, reject) => {
      void ended?.then(resolve);
      const abort = () =>
        reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
      if (signal.aborted) abort();
      else signal.addEventListener("abort", abort);
    });
  }

  function mockRunStream(
    events: RunEvent[] = [{ event: "values", data: { messages: [] } }],
    options: { created?: Promise<void>; ended?: Promise<void> } = {}
  ) {
    (client.runs.stream as Mock).mockImplementation(
      (_threadId: string, _assistantId: string, payload: RunsStreamPayload) => ({
        async *[Symbol.asyncIterator]() {
          await Promise.race([options.created, openUntil(payload.signal)]);
          payload.onRunCreated?.({ run_id: "run-1" });
          yield* events;
          await openUntil(payload.signal, options.ended);
        },
      })
    );
  }

  function mockJoinStream(events: RunEvent[] = [], ended?: Promise<void>) {
    (client.runs.joinStream as Mock).mockImplementation(
      (_threadId: string, _runId: string, payload: RunsStreamPayload) => ({
        async *[Symbol.asyncIterator]() {
          yield* events;
          await openUntil(payload.signal, ended);
        },
      })
    );
  }

  function listRuns(running: unknown[], pending: unknown[] = []) {
    (client.runs.list as Mock).mockImplementation(
      (_threadId: string, options: { status: string }) =>
        Promise.resolve(options.status === "running" ? running : pending)
    );
  }

  function lookupUntil(answered: Promise<void>) {
    (client.runs.list as Mock)
      .mockClear()
      .mockImplementation((_threadId: string, options: { status: string }) =>
        options.status === "running"
          ? answered.then(() => [])
          : Promise.resolve([])
      );
  }

  const stateRead = (orch: StreamOrchestrator<TestState>) =>
    vi.waitFor(() => expect(orch.historyData.data).toBeDefined());

  const message = (id: string) => ({ id, content: id, type: "human" });

  const answeredElsewhere = (id: string) => ({
    event: "error",
    data: {
      error: "UnknownInterruptError",
      message: `Unknown or already-consumed interrupt: ${id}`,
      reason: "not_pending",
      interrupt_ids: [id],
      pending_ids: [],
    },
  });

  const streamInput = (call = 0) =>
    (client.runs.stream as Mock).mock.calls[call][2].input;

  it("starts over a message that a new run sends again", async () => {
    const tool = (id: string) => ({
      event: "messages",
      data: [{ id, type: "tool", content: id, tool_call_id: id }, {}],
    });
    mockRunStream([tool("c")], { ended: Promise.resolve() });
    const orch = orchestrator();
    orch.initThreadId("t1");
    await orch.submit({ messages: [] });
    const ended = deferred();
    mockRunStream([tool("c"), tool("d")], { ended: ended.promise });
    const run = orch.submit({ messages: [] });
    await vi.waitFor(() =>
      expect(orch.stream.values?.messages).toHaveLength(2)
    );

    expect(
      orch.stream.values?.messages.map((message) => message.content)
    ).toEqual(["c", "d"]);
    ended.resolve();
    await run;
    orch.dispose();
  });

  describe("durableRuns", () => {
    it.each([
      { durableRuns: undefined, streamResumable: true, onDisconnect: "continue" },
      { durableRuns: false, streamResumable: false, onDisconnect: "cancel" },
    ])(
      "durableRuns $durableRuns: a new thread's run creates it, with onDisconnect $onDisconnect",
      async ({ durableRuns, streamResumable, onDisconnect }) => {
        mockRunStream(undefined, { ended: Promise.resolve() });
        const orch = orchestrator({ durableRuns });

        await orch.submit({ messages: [] });

        expect(client.threads.create).not.toHaveBeenCalled();
        expect(client.runs.stream).toHaveBeenCalledWith(
          orch.threadId,
          "test-assistant",
          expect.objectContaining({
            streamResumable,
            onDisconnect,
            ifNotExists: "create",
          })
        );
        orch.dispose();
      }
    );

    it("stop() cancels the run it streams, which then ends stopped", async () => {
      mockRunStream();
      const onRunEnd = vi.fn();
      const orch = orchestrator({ onRunEnd });
      orch.initThreadId("t1");

      void orch.submit({ messages: [] });
      await vi.waitFor(() => expect(orch.isLoading).toBe(true));
      await orch.stop();

      expect(client.runs.cancel).toHaveBeenCalledExactlyOnceWith("t1", "run-1");
      await vi.waitFor(() =>
        expect(onRunEnd).toHaveBeenCalledWith({
          runId: "run-1",
          reason: "stopped",
        })
      );
      orch.dispose();
    });

    it("stop() before the run's id arrives ends it stopped at once and cancels the run once the id does", async () => {
      const created = deferred();
      mockRunStream(undefined, { created: created.promise });
      const onRunEnd = vi.fn();
      const orch = orchestrator({ onRunEnd });
      orch.initThreadId("t1");

      void orch.submit({ messages: [] });
      await vi.waitFor(() => expect(client.runs.stream).toHaveBeenCalled());
      await orch.stop();
      await vi.waitFor(() => expect(orch.isLoading).toBe(false));
      expect(client.runs.cancel).not.toHaveBeenCalled();

      created.resolve();
      await vi.waitFor(() =>
        expect(client.runs.cancel).toHaveBeenCalledExactlyOnceWith(
          "t1",
          "run-1"
        )
      );
      expect(onRunEnd.mock.calls).toEqual([[{ reason: "stopped" }]]);
      orch.dispose();
    });

    it.each([
      { name: "a new thread", threadId: undefined },
      { name: "a thread", threadId: "t1" },
    ])(
      "stop() right after a submit on $name sends nothing, ends it stopped, and the next submit runs",
      async ({ threadId }) => {
        mockRunStream(undefined, { ended: Promise.resolve() });
        const onRunEnd = vi.fn();
        const orch = orchestrator({ onRunEnd });
        orch.initThreadId(threadId);

        const submitted = orch.submit({ messages: [] });
        await orch.stop();
        await submitted;

        expect(client.threads.create).not.toHaveBeenCalled();
        expect(client.runs.stream).not.toHaveBeenCalled();
        expect(orch.isLoading).toBe(false);
        expect(onRunEnd.mock.calls).toEqual([[{ reason: "stopped" }]]);

        await orch.submit({ messages: [] });
        expect(client.runs.stream).toHaveBeenCalledOnce();
        orch.dispose();
      }
    );

    it("stop() before the run's request is sent sends none, also after a thread switch", async () => {
      const info = deferred();
      const read = vi.fn(() => info.promise.then(() => ({ flags: {} })));
      const waiting = createMockClient({ info: read } as Partial<Client>);
      client = waiting;
      mockRunStream(undefined, { created: new Promise(() => {}) });
      const orch = orchestrator();
      // A tracked `tools` mode waits for /info to pick the run's modes.
      orch.trackStreamMode("tools");

      void orch.submit({ messages: [] });
      await vi.waitFor(() => expect(read).toHaveBeenCalled());
      orch.switchThread("t2");
      await orch.stop();
      info.resolve();
      await vi.waitFor(() => expect(client.runs.stream).toHaveBeenCalled());

      const request: AbortSignal = (client.runs.stream as Mock).mock.calls[0][2]
        .signal;
      expect(request.aborted).toBe(true);
      orch.dispose();
    });

    it("stop() before an id that never arrives stops at once and closes the request after 5 s", async () => {
      vi.useFakeTimers();
      try {
        mockRunStream(undefined, { created: new Promise<void>(() => {}) });
        const orch = orchestrator();
        orch.initThreadId("t1");
        void orch.submit({ messages: [] });
        await vi.advanceTimersByTimeAsync(0);
        const request: AbortSignal = (client.runs.stream as Mock).mock
          .calls[0][2].signal;

        await orch.stop();
        await vi.advanceTimersByTimeAsync(0);
        expect(orch.isLoading).toBe(false);
        await vi.advanceTimersByTimeAsync(4_000);
        expect(request.aborted).toBe(false);
        await vi.advanceTimersByTimeAsync(1_000);

        expect(request.aborted).toBe(true);
        expect(client.runs.cancel).not.toHaveBeenCalled();
        orch.dispose();
      } finally {
        vi.useRealTimers();
      }
    });

    it("stop() cancels the run it found after a load", async () => {
      listRuns([{ run_id: "run-9" }]);
      mockJoinStream();
      const orch = orchestrator();
      orch.initThreadId("t1");

      await vi.waitFor(() => expect(orch.isLoading).toBe(true));
      await orch.stop();

      expect(client.runs.cancel).toHaveBeenCalledExactlyOnceWith("t1", "run-9");
      orch.dispose();
    });

    it("stop() leaves a run the app joined going", async () => {
      mockJoinStream();
      const orch = orchestrator();
      orch.initThreadId("t1");
      await orch.hydrationPromise;

      void orch.joinStream("run-9");
      await vi.waitFor(() => expect(orch.isLoading).toBe(true));
      await orch.stop();

      expect(orch.isLoading).toBe(false);
      expect(client.runs.cancel).not.toHaveBeenCalled();
      orch.dispose();
    });

    it.each([
      {
        name: "stop({ cancel: false })",
        end: (orch: StreamOrchestrator<TestState>) =>
          orch.stop({ cancel: false }),
      },
      {
        name: "dispose()",
        end: (orch: StreamOrchestrator<TestState>) => orch.dispose(),
      },
    ])("$name leaves the run going", async ({ end }) => {
      mockRunStream();
      const orch = orchestrator();
      orch.initThreadId("t1");

      void orch.submit({ messages: [] });
      await vi.waitFor(() => expect(orch.isLoading).toBe(true));
      await end(orch);
      await flushMicrotasks();

      expect(client.runs.cancel).not.toHaveBeenCalled();
      orch.dispose();
    });
  });

  describe("its own run", () => {
    it("streams once when a join of it arrives before its id", async () => {
      const created = deferred();
      mockRunStream(undefined, {
        created: created.promise,
        ended: Promise.resolve(),
      });
      const orch = orchestrator();
      orch.initThreadId("t1");

      const submitted = orch.submit({ messages: [] });
      const joined = orch.joinStream("run-1");
      created.resolve();
      await Promise.all([submitted, joined]);

      expect(client.runs.joinStream).not.toHaveBeenCalled();
      orch.dispose();
    });

    it("sends a server-queued run only once the run being submitted exists", async () => {
      const created = deferred();
      mockRunStream(undefined, { created: created.promise });
      const orch = orchestrator();
      orch.initThreadId("t1");

      void orch.submit({ messages: [] });
      const queued = orch.submit({ messages: [] });
      await flushMicrotasks(10);
      expect(client.runs.create).not.toHaveBeenCalled();

      created.resolve();
      await queued;
      expect(client.runs.create).toHaveBeenCalledOnce();
      await orch.stop();
      orch.dispose();
    });

    it("creates the runs submitted during a run one at a time, in submit order, past one that fails", async () => {
      mockRunStream();
      const firstCreate = deferred();
      (client.runs.create as Mock)
        .mockImplementationOnce(async () => {
          await firstCreate.promise;
          return { run_id: "run-2", created_at: "2026-01-01" };
        })
        .mockRejectedValueOnce(new Error("HTTP 500"))
        .mockResolvedValueOnce({ run_id: "run-4", created_at: "2026-01-03" });
      const onError = vi.fn();
      const orch = orchestrator({ onError });
      orch.initThreadId("t1");
      void orch.submit({ messages: [] });
      await vi.waitFor(() => expect(orch.isLoading).toBe(true));

      const queued = [1, 2, 3].map(() => orch.submit({ messages: [] }));
      await vi.waitFor(() => expect(client.runs.create).toHaveBeenCalled());
      await flushMicrotasks(10);
      expect(client.runs.create).toHaveBeenCalledOnce();
      firstCreate.resolve();
      await Promise.all(queued);

      expect(orch.queueEntries.map(({ id }) => id)).toEqual(["run-2", "run-4"]);
      expect(onError).toHaveBeenCalledOnce();
      await orch.stop();
      orch.dispose();
    });

    it.each([
      {
        name: "clearQueue()",
        drop: (orch: StreamOrchestrator<TestState>) => orch.clearQueue(),
      },
      {
        name: "a thread switch",
        drop: (orch: StreamOrchestrator<TestState>) => orch.switchThread("t2"),
      },
    ])(
      "$name cancels a queued run whose create was in flight and never creates the ones waiting",
      async ({ drop }) => {
        mockRunStream();
        mockJoinStream([], Promise.resolve());
        const firstCreate = deferred();
        (client.runs.create as Mock).mockImplementationOnce(async () => {
          await firstCreate.promise;
          return { run_id: "run-2", created_at: "2026-01-01" };
        });
        const orch = orchestrator();
        orch.initThreadId("t1");
        void orch.submit({ messages: [] });
        await vi.waitFor(() => expect(orch.isLoading).toBe(true));

        const queued = [1, 2].map(() => orch.submit({ messages: [] }));
        await vi.waitFor(() => expect(client.runs.create).toHaveBeenCalled());
        await drop(orch);
        firstCreate.resolve();
        await Promise.all(queued);

        expect(client.runs.create).toHaveBeenCalledOnce();
        expect(client.runs.cancel).toHaveBeenCalledWith("t1", "run-2");
        expect(orch.queueEntries).toEqual([]);
        expect(client.runs.joinStream).not.toHaveBeenCalled();
        await orch.stop();
        orch.dispose();
      }
    );

    it("streams a queued run whose create returns after the run before it ended", async () => {
      const firstEnded = deferred();
      mockRunStream(undefined, { ended: firstEnded.promise });
      mockJoinStream([], Promise.resolve());
      const created = deferred();
      (client.runs.create as Mock).mockImplementationOnce(async () => {
        await created.promise;
        return { run_id: "run-2", created_at: "2026-01-01" };
      });
      const orch = orchestrator();
      orch.initThreadId("t1");
      void orch.submit({ messages: [] });
      await vi.waitFor(() => expect(orch.isLoading).toBe(true));

      const queued = orch.submit({ messages: [] });
      await vi.waitFor(() => expect(client.runs.create).toHaveBeenCalled());
      firstEnded.resolve();
      await vi.waitFor(() => expect(orch.isLoading).toBe(false));
      created.resolve();
      await queued;

      await vi.waitFor(() =>
        expect(client.runs.joinStream).toHaveBeenCalledWith(
          "t1",
          "run-2",
          expect.anything()
        )
      );
      orch.dispose();
    });

    it.each([
      {
        name: "running to the end",
        whileWaiting: undefined,
        after: ["ended run-1 success", "created run-2", "ended run-2 success"],
      },
      {
        name: "stopped while it waits",
        whileWaiting: (orch: StreamOrchestrator<TestState>) => orch.stop(),
        after: ["ended run-1 success", "created run-2", "ended run-2 stopped"],
      },
      {
        name: "disposed while it waits",
        whileWaiting: (orch: StreamOrchestrator<TestState>) => orch.dispose(),
        after: [],
      },
    ])(
      "calls onCreated for each run it queued as it starts, after the run before it ended, $name",
      async ({ whileWaiting, after }) => {
        const firstEnded = deferred();
        mockRunStream(undefined, { ended: firstEnded.promise });
        mockJoinStream([], Promise.resolve());
        const firstStatus = deferred();
        (client.runs.get as Mock).mockImplementation(
          async (_threadId: string, runId: string) => {
            if (runId === "run-1") await firstStatus.promise;
            return { status: "success" };
          }
        );
        (client.runs.create as Mock)
          .mockResolvedValueOnce({ run_id: "run-2", created_at: "2026-01-01" })
          .mockResolvedValueOnce({ run_id: "run-3", created_at: "2026-01-02" });
        const calls: string[] = [];
        const orch = orchestrator({
          onCreated: ({ run_id }) => calls.push(`created ${run_id}`),
          onRunEnd: ({ runId, reason }) =>
            calls.push(`ended ${runId} ${reason}`),
        });
        orch.initThreadId("t1");

        void orch.submit({ messages: [] });
        await vi.waitFor(() => expect(calls).toEqual(["created run-1"]));
        await orch.submit({ messages: [] });
        await orch.submit({ messages: [] });
        await orch.cancelQueueItem("run-3");
        expect(calls).toEqual(["created run-1"]);

        firstEnded.resolve();
        await vi.waitFor(() => expect(orch.queueSize).toBe(0));
        await flushMicrotasks(20);
        await whileWaiting?.(orch);
        await flushMicrotasks(20);
        firstStatus.resolve();

        await vi.waitFor(() =>
          expect(calls).toEqual(["created run-1", ...after])
        );
        orch.dispose();
      }
    );

    it.each([
      {
        name: "a thread switch",
        whileWaiting: (orch: StreamOrchestrator<TestState>) =>
          orch.switchThread("t2"),
      },
      {
        name: "a stop",
        whileWaiting: (orch: StreamOrchestrator<TestState>) => orch.stop(),
      },
    ])(
      "doesn't show the input of a run it queued after $name while the run waits its turn",
      async ({ whileWaiting }) => {
        const firstEnded = deferred();
        mockRunStream(undefined, { ended: firstEnded.promise });
        mockJoinStream([], new Promise(() => {}));
        const firstStatus = deferred();
        (client.runs.get as Mock).mockImplementation(
          async (_threadId: string, runId: string) => {
            if (runId === "run-1") await firstStatus.promise;
            return { status: "success" };
          }
        );
        (client.runs.create as Mock).mockResolvedValueOnce({
          run_id: "run-2",
          created_at: "2026-01-01",
        });
        // The end of the run before it waits for its status.
        const orch = orchestrator({ onRunEnd: () => {} });
        orch.initThreadId("t1");
        void orch.submit({ messages: [] });
        await vi.waitFor(() => expect(orch.isLoading).toBe(true));
        await orch.submit({
          messages: [{ id: "q1", type: "human", content: "queued" }],
        });

        firstEnded.resolve();
        await vi.waitFor(() => expect(orch.queueSize).toBe(0));
        await flushMicrotasks(20);
        await whileWaiting(orch);
        firstStatus.resolve();
        await flushMicrotasks(20);

        expect(orch.messages.map(({ id }) => id)).not.toContain("q1");
        orch.dispose();
      }
    );

    it("turns off the v3 marker on every run it creates", async () => {
      mockRunStream();
      const config = { configurable: { user_id: "u1" } };
      const orch = orchestrator();
      orch.initThreadId("t1");

      void orch.submit({ messages: [] }, { config });
      await vi.waitFor(() => expect(orch.isLoading).toBe(true));
      await orch.submit({ messages: [] }, { config });

      const runConfig = {
        configurable: { user_id: "u1", __event_streaming_v2: false },
      };
      expect((client.runs.stream as Mock).mock.calls[0][2].config).toEqual(
        runConfig
      );
      expect((client.runs.create as Mock).mock.calls[0][2].config).toEqual(
        runConfig
      );
      await orch.stop();
      orch.dispose();
    });

    it("leaves the v3 marker off a run that sends context, which the server would refuse", async () => {
      mockRunStream(undefined, { ended: Promise.resolve() });
      const orch = orchestrator();
      orch.initThreadId("t1");

      await orch.submit({ messages: [] }, { context: { user_id: "u1" } });

      expect((client.runs.stream as Mock).mock.calls[0][2]).toMatchObject({
        config: undefined,
        context: { user_id: "u1" },
      });
      orch.dispose();
    });

    it("passes the reconnect options to its run streams and joins", async () => {
      const reconnect = {
        maxReconnectAttempts: 2,
        reconnectDelayMs: () => 10,
        onReconnect: vi.fn(),
        onConnected: vi.fn(),
        streamIdleReconnect: 0,
      };
      mockRunStream(undefined, { ended: Promise.resolve() });
      mockJoinStream([], Promise.resolve());
      const orch = orchestrator(reconnect);
      orch.initThreadId("t1");

      await orch.submit({ messages: [] });
      await orch.joinStream("run-2");

      expect((client.runs.stream as Mock).mock.calls[0][2]).toMatchObject(
        reconnect
      );
      expect((client.runs.joinStream as Mock).mock.calls[0][2]).toMatchObject(
        reconnect
      );
      orch.dispose();
    });
  });

  describe("newTurnAfter", () => {
    const serveThread = (...ids: string[]) =>
      (client.threads.getState as Mock).mockResolvedValue(
        createThreadState({ messages: ids.map(message) })
      );

    it("names the last message shown before a run with input, and nothing once it ends or for a resume", async () => {
      serveThread("m1", "m2");
      const ended = deferred();
      mockRunStream([], { ended: ended.promise });
      const orch = orchestrator();
      orch.initThreadId("t1");
      await orch.hydrationPromise;

      void orch.submit({ messages: [message("m3")] });
      await vi.waitFor(() => expect(client.runs.stream).toHaveBeenCalledOnce());
      expect(orch.newTurnAfter).toBe("m2");
      ended.resolve();
      await vi.waitFor(() => expect(orch.isLoading).toBe(false));
      expect(orch.newTurnAfter).toBeUndefined();

      mockRunStream([], { ended: deferred().promise });
      void orch.submit({ messages: [] }, { command: { resume: "yes" } });
      await vi.waitFor(() => expect(client.runs.stream).toHaveBeenCalledTimes(2));
      expect(orch.isLoading).toBe(true);
      expect(orch.newTurnAfter).toBeUndefined();
      await orch.stop({ cancel: false });
      orch.dispose();
    });

    it("names the last message a thread's load shows to a submit waiting for that load", async () => {
      const read = deferred();
      (client.threads.getState as Mock).mockReturnValueOnce(
        read.promise.then(() =>
          createThreadState({ messages: [message("m1"), message("a1")] })
        )
      );
      const lookup = deferred();
      lookupUntil(lookup.promise);
      mockRunStream([], { ended: deferred().promise });
      const orch = orchestrator();
      orch.initThreadId("t1");

      void orch.submit({ messages: [message("m2")] });
      await vi.waitFor(() => expect(orch.isLoading).toBe(true));
      read.resolve();
      await vi.waitFor(() => expect(orch.messages).toHaveLength(2));
      expect(orch.headUnconfirmed).toBe(false);
      expect(orch.newTurnAfter).toBe("a1");

      lookup.resolve();
      await vi.waitFor(() => expect(client.runs.stream).toHaveBeenCalled());
      expect(orch.newTurnAfter).toBe("a1");
      await orch.stop({ cancel: false });
      orch.dispose();
    });

    it("leaves the run after a submit stopped while it waited for its thread's load no newTurnAfter", async () => {
      const head = createThreadState({
        messages: [message("m1"), message("a1")],
      });
      const read = deferred();
      (client.threads.getState as Mock)
        .mockReturnValueOnce(read.promise.then(() => head))
        .mockResolvedValue(head);
      const lookup = deferred();
      lookupUntil(lookup.promise);
      mockJoinStream();
      const orch = orchestrator();
      orch.initThreadId("t1");
      void orch.submit({ messages: [message("m2")] });
      await vi.waitFor(() => expect(orch.isLoading).toBe(true));
      read.resolve();
      await vi.waitFor(() => expect(orch.messages).toHaveLength(2));
      const stopped = orch.stop({ cancel: false });
      lookup.resolve();
      await stopped;
      await vi.waitFor(() => expect(orch.isLoading).toBe(false));
      const seen: Array<string | undefined> = [];
      orch.subscribe(() => seen.push(orch.newTurnAfter));

      void orch.joinStream("run-9");
      await vi.waitFor(() => expect(client.runs.joinStream).toHaveBeenCalled());

      expect(client.runs.stream).not.toHaveBeenCalled();
      expect(seen).not.toContain("a1");
      expect(orch.newTurnAfter).toBeUndefined();
      await orch.stop({ cancel: false });
      orch.dispose();
    });

    it.each([
      { head: ["m1", "a1"], shows: "doesn't show", newTurnAfter: "a1" },
      { head: ["m1", "q1"], shows: "shows", newTurnAfter: undefined },
    ])(
      "names the last message before a server-queued run when the head read after the run before it $shows its input",
      async ({ head, newTurnAfter }) => {
        serveThread("m1");
        const first = deferred();
        mockRunStream([], { ended: first.promise });
        (client.runs.create as Mock).mockResolvedValue({
          run_id: "run-2",
          created_at: "2026-01-01",
        });
        mockJoinStream();
        const orch = orchestrator();
        orch.initThreadId("t1");
        await orch.hydrationPromise;
        void orch.submit({ messages: [message("m2")] });
        await vi.waitFor(() => expect(orch.isLoading).toBe(true));
        await orch.submit({
          messages: [{ type: "human", content: "q" }],
        } as unknown as TestState);
        const [queued] = (client.runs.create as Mock).mock.calls[0][2].input
          .messages;

        serveThread(...head.map((id) => (id === "q1" ? queued.id : id)));
        const seen: Array<string | undefined> = [];
        orch.subscribe(() => seen.push(orch.newTurnAfter));
        first.resolve();
        await vi.waitFor(() =>
          expect(client.runs.joinStream).toHaveBeenCalledWith(
            "t1",
            "run-2",
            expect.anything()
          )
        );

        expect(orch.newTurnAfter).toBe(newTurnAfter);
        expect(seen.at(-1), "what subscribers last heard").toBe(newTurnAfter);
        await orch.stop({ cancel: false });
        orch.dispose();
      }
    );

    it.each([
      { create: "answered", held: false },
      { create: "still on its way", held: true },
    ])(
      "keeps a run loading until the read after it lands when a server-queued run is behind it, its create $create, then joins that run with its input shown",
      async ({ held }) => {
        serveThread("m1");
        const first = deferred();
        mockRunStream([], { ended: first.promise });
        const created = deferred();
        (client.runs.create as Mock).mockImplementation(async () => {
          if (held) await created.promise;
          return { run_id: "run-2", created_at: "2026-01-01" };
        });
        mockJoinStream();
        const orch = orchestrator();
        orch.initThreadId("t1");
        await orch.hydrationPromise;
        void orch.submit({ messages: [message("m2")] });
        await vi.waitFor(() => expect(orch.isLoading).toBe(true));
        const queuing = orch.submit({
          messages: [{ type: "human", content: "q" }],
        } as unknown as TestState);
        await vi.waitFor(() => expect(client.runs.create).toHaveBeenCalled());
        if (!held) await queuing;
        const [queued] = (client.runs.create as Mock).mock.calls[0][2].input
          .messages;
        const read = deferred();
        (client.threads.getState as Mock).mockReturnValueOnce(
          read.promise.then(() =>
            createThreadState({
              messages: [message("m1"), message("m2"), message(queued.id)],
            })
          )
        );

        first.resolve();
        await vi.waitFor(() =>
          expect(client.threads.getState).toHaveBeenCalledTimes(2)
        );
        created.resolve();
        await queuing;
        await flushMicrotasks();
        expect(orch.isLoading).toBe(true);
        expect(client.runs.joinStream).not.toHaveBeenCalled();
        read.resolve();

        await vi.waitFor(() =>
          expect(client.runs.joinStream).toHaveBeenCalledWith(
            "t1",
            "run-2",
            expect.anything()
          )
        );
        expect(orch.messages.map(({ id }) => id)).toEqual([
          "m1",
          "m2",
          queued.id,
        ]);
        await orch.stop({ cancel: false });
        orch.dispose();
      }
    );
  });

  describe("onRunEnd", () => {
    const end = (status: string) => ({ event: "end", data: { status } });
    const error = (name: string) => ({
      event: "error",
      data: { error: name, message: name },
    });

    it.each([
      { name: "an end event", events: [end("success")], reason: "success" },
      {
        name: "a root interrupt",
        events: [{ event: "updates", data: { __interrupt__: [] } }, end("success")],
        reason: "interrupt",
      },
      { name: "a timeout", events: [end("timeout")], reason: "error" },
      { name: "an error event", events: [error("ValueError")], reason: "error" },
      { name: "a cancel", events: [error("UserInterrupt")], reason: "stopped" },
    ])("says $reason after $name", async ({ events, reason }) => {
      mockRunStream(events, { ended: Promise.resolve() });
      const onRunEnd = vi.fn();
      const orch = orchestrator({ onRunEnd });
      orch.initThreadId("t1");

      await orch.submit({ messages: [] });

      await vi.waitFor(() =>
        expect(onRunEnd).toHaveBeenCalledExactlyOnceWith({
          runId: "run-1",
          reason,
        })
      );
      expect(client.runs.get).not.toHaveBeenCalled();
      orch.dispose();
    });

    it.each([
      { name: "the run's status", read: () => Promise.resolve({ status: "error" }), reason: "error" },
      {
        name: "a 404 for a rolled back run",
        read: () => Promise.reject(Object.assign(new Error(), { status: 404 })),
        reason: "stopped",
      },
    ])("without an end event, takes $name", async ({ read, reason }) => {
      mockRunStream(undefined, { ended: Promise.resolve() });
      (client.runs.get as Mock).mockImplementation(read);
      const onRunEnd = vi.fn();
      const orch = orchestrator({ onRunEnd });
      orch.initThreadId("t1");

      await orch.submit({ messages: [] });

      await vi.waitFor(() =>
        expect(onRunEnd).toHaveBeenCalledExactlyOnceWith({
          runId: "run-1",
          reason,
        })
      );
      expect(client.runs.get).toHaveBeenCalledWith("t1", "run-1");
      orch.dispose();
    });
  });

  describe("thread loads", () => {
    it("hydrationPromise settles once the thread's state is read", async () => {
      let read!: (state: unknown) => void;
      (client.threads.getState as Mock).mockReturnValueOnce(
        new Promise((resolve) => {
          read = resolve;
        })
      );
      const orch = orchestrator();
      orch.initThreadId("t1");
      let settled = false;
      void orch.hydrationPromise.then(() => {
        settled = true;
      });

      await flushMicrotasks();
      expect(settled).toBe(false);
      read(createThreadState({ messages: [message("m1")] }));
      await orch.hydrationPromise;

      expect(settled).toBe(true);
      expect(orch.messages).toEqual([message("m1")]);
      orch.dispose();
    });

    it("hydrate() reads the thread again and shows it over values an earlier run left", async () => {
      mockRunStream(
        [{ event: "values", data: { messages: [message("streamed")] } }],
        { ended: Promise.resolve() }
      );
      const orch = orchestrator();
      orch.initThreadId("t1");
      await orch.hydrationPromise;
      await orch.submit({ messages: [] });
      expect(orch.messages).toEqual([message("streamed")]);

      (client.threads.getState as Mock).mockResolvedValueOnce(
        createThreadState({ messages: [message("saved")] })
      );
      await orch.hydrate();

      expect(orch.messages).toEqual([message("saved")]);
      orch.dispose();
    });

    it("hydrate() with another thread switches to it", async () => {
      const orch = orchestrator();
      orch.initThreadId("t1");

      await orch.hydrate("t2");

      expect(orch.threadId).toBe("t2");
      expect(client.threads.getState).toHaveBeenLastCalledWith("t2");
      orch.dispose();
    });

    it("joins the thread's running run from the loaded checkpoint, naming no stream mode", async () => {
      listRuns([{ run_id: "run-9" }]);
      mockJoinStream([], Promise.resolve());
      const orch = orchestrator();

      orch.initThreadId("t1");
      await orch.hydrationPromise;

      expect(client.runs.list).toHaveBeenCalledWith("t1", {
        status: "running",
        limit: 1,
        select: ["run_id", "kwargs"],
        signal: expect.any(AbortSignal),
      });
      expect(client.runs.joinStream).toHaveBeenCalledExactlyOnceWith(
        "t1",
        "run-9",
        expect.objectContaining({
          lastEventId: "-1",
          checkpointId: "cp1",
          streamMode: undefined,
        })
      );
      orch.dispose();
    });

    it("doesn't show again the input of a running run whose step it read", async () => {
      (client.threads.getState as Mock).mockResolvedValue({
        ...createThreadState({
          messages: [{ id: "h1", type: "human", content: "from slack" }],
        }),
        metadata: { run_id: "run-9" },
      });
      listRuns([
        {
          run_id: "run-9",
          kwargs: {
            input: { messages: [{ role: "user", content: "from slack" }] },
          },
        },
      ]);
      mockJoinStream(
        [
          {
            event: "messages",
            data: [{ id: "a1", type: "ai", content: "On it" }, {}],
          },
        ],
        new Promise(() => {})
      );
      const orch = orchestrator();

      orch.initThreadId("t1");

      await vi.waitFor(() =>
        expect(orch.messages.map(({ id }) => id)).toEqual(["h1", "a1"])
      );
      orch.dispose();
    });

    it("with durableRuns false, loads a thread without asking for its runs", async () => {
      const orch = orchestrator({ durableRuns: false });

      orch.initThreadId("t1");
      await orch.hydrationPromise;

      expect(client.runs.list).not.toHaveBeenCalled();
      orch.dispose();
    });

    const breakpointHead = {
      ...createThreadState({ messages: [] }),
      next: ["agent"],
    };
    const interruptHead = {
      ...breakpointHead,
      tasks: [
        {
          id: "task-1",
          name: "agent",
          error: null,
          interrupts: [{ id: "int-1", value: "approve?" }],
        },
      ],
    };
    const heads = [
      {
        shown: "a breakpoint",
        head: breakpointHead,
        interrupts: [{ when: "breakpoint" }],
      },
      {
        shown: "an interrupt",
        head: interruptHead,
        interrupts: [{ id: "int-1", value: "approve?" }],
      },
    ];

    function interruptsOnEveryNotify(orch: StreamOrchestrator<TestState>) {
      const seen: unknown[][] = [];
      orch.subscribe(() => seen.push(orch.interrupts));
      return seen;
    }

    it("reads the thread again when its run ended during the load, showing no breakpoint from the earlier read", async () => {
      const reread = deferred();
      (client.threads.getState as Mock)
        .mockResolvedValueOnce(breakpointHead)
        .mockReturnValueOnce(
          reread.promise.then(() => createThreadState({ messages: [] }))
        );
      const orch = orchestrator();
      const seen = interruptsOnEveryNotify(orch);

      orch.initThreadId("t1");
      await vi.waitFor(() =>
        expect(client.threads.getState).toHaveBeenCalledTimes(2)
      );
      reread.resolve();
      await orch.hydrationPromise;

      expect(client.runs.joinStream).not.toHaveBeenCalled();
      expect(seen.flat()).toEqual([]);
      orch.dispose();
    });

    it.each(heads)(
      "shows $shown only once the load finds no run going on it",
      async ({ head, interrupts }) => {
        (client.threads.getState as Mock).mockResolvedValue(head);
        const lookup = deferred();
        lookupUntil(lookup.promise);
        const orch = orchestrator();

        orch.initThreadId("t1");
        await stateRead(orch);

        expect(orch.interrupts).toEqual([]);
        expect(orch.interrupt).toBeUndefined();

        lookup.resolve();
        await orch.hydrationPromise;
        expect(orch.interrupts).toEqual(interrupts);
        orch.dispose();
      }
    );

    it.each(heads)(
      "never shows $shown while a load joins the run going on it",
      async ({ head }) => {
        (client.threads.getState as Mock).mockResolvedValueOnce(head);
        listRuns([{ run_id: "run-9" }]);
        const ended = deferred();
        mockJoinStream([], ended.promise);
        const orch = orchestrator();
        const seen = interruptsOnEveryNotify(orch);

        orch.initThreadId("t1");
        await vi.waitFor(() => expect(orch.isLoading).toBe(true));
        ended.resolve();
        await vi.waitFor(() => expect(orch.isLoading).toBe(false));

        expect(seen.flat()).toEqual([]);
        orch.dispose();
      }
    );

    it("hydrate() keeps showing the breakpoint on screen while it reads the thread again", async () => {
      (client.threads.getState as Mock).mockResolvedValue(breakpointHead);
      const orch = orchestrator();
      orch.initThreadId("t1");
      await orch.hydrationPromise;
      const lookup = deferred();
      lookupUntil(lookup.promise);
      const seen = interruptsOnEveryNotify(orch);

      const reload = orch.hydrate();
      expect(orch.interrupts).toEqual([{ when: "breakpoint" }]);
      await vi.waitFor(() => expect(client.runs.list).toHaveBeenCalled());
      lookup.resolve();
      await reload;

      expect(seen.length).toBeGreaterThan(0);
      for (const interrupts of seen) {
        expect(interrupts).toEqual([{ when: "breakpoint" }]);
      }
      orch.dispose();
    });

    it("hydrate() during a load keeps hiding the head that load hasn't checked", async () => {
      (client.threads.getState as Mock).mockResolvedValue(breakpointHead);
      const lookup = deferred();
      lookupUntil(lookup.promise);
      const orch = orchestrator();
      orch.initThreadId("t1");
      await stateRead(orch);
      lookupUntil(lookup.promise);

      const reload = orch.hydrate();
      await vi.waitFor(() =>
        expect(client.runs.list).toHaveBeenCalledWith(
          "t1",
          expect.objectContaining({ status: "running" })
        )
      );
      expect(orch.interrupts).toEqual([]);

      lookup.resolve();
      await reload;
      expect(orch.interrupts).toEqual([{ when: "breakpoint" }]);
      orch.dispose();
    });

    const toolHead = {
      ...createThreadState({ messages: [] }),
      next: ["tools"],
      tasks: [
        {
          id: "task-1",
          name: "tools",
          error: null,
          interrupts: [
            {
              id: "int-1",
              value: {
                type: "tool",
                toolCall: {
                  id: "call-1",
                  name: "get_weather",
                  args: { city: "SF" },
                },
              },
            },
          ],
        },
      ],
    };
    const weatherTool = (): HeadlessToolImplementation<
      { city: string },
      string
    > => ({
      tool: { name: "get_weather" },
      execute: vi.fn().mockResolvedValue("sunny"),
    });

    function inactive(options?: Partial<StreamOrchestratorOptions<TestState>>) {
      return new StreamOrchestrator<TestState>(
        createOptions(options),
        createAccessors(client)
      );
    }

    it("a load before activate() joins its running run only once activated, running none of its calls", async () => {
      const tool = weatherTool();
      (client.threads.getState as Mock).mockResolvedValueOnce(toolHead);
      listRuns([{ run_id: "run-9" }]);
      mockJoinStream([], Promise.resolve());
      const orch = inactive({ tools: [tool] });

      orch.initThreadId("t1");
      await orch.hydrationPromise;
      await flushMicrotasks(20);
      expect(client.runs.joinStream).not.toHaveBeenCalled();
      expect(orch.isLoading).toBe(true);

      orch.activate();
      await vi.waitFor(() => expect(orch.isLoading).toBe(false));
      await flushMicrotasks(20);
      expect(client.runs.joinStream).toHaveBeenCalledOnce();
      expect(tool.execute).not.toHaveBeenCalled();
      orch.dispose();
    });

    it.each([
      { found: "nothing", running: [] },
      { found: "a running run", running: [{ run_id: "run-9" }] },
    ])(
      "an engine never activated, whose load found $found, still sends a submit made during its run once the run ends",
      async ({ running }) => {
        listRuns(running);
        const ended = deferred();
        mockRunStream(undefined, { ended: ended.promise });
        const orch = inactive({ queue: "local" });
        orch.initThreadId("t1");
        await orch.hydrationPromise;

        void orch.submit({ messages: [] });
        await vi.waitFor(() => expect(orch.isLoading).toBe(true));
        void orch.submit({ messages: [] });
        ended.resolve();

        await vi.waitFor(() =>
          expect(client.runs.stream).toHaveBeenCalledTimes(2)
        );
        orch.dispose();
      }
    );

    it("an engine never activated runs the tool calls its run's last read shows", async () => {
      const tool = weatherTool();
      (client.threads.getState as Mock)
        .mockResolvedValueOnce(breakpointHead)
        .mockResolvedValueOnce(breakpointHead)
        .mockResolvedValue(toolHead);
      mockRunStream(undefined, { ended: Promise.resolve() });
      const orch = inactive({ tools: [tool] });
      orch.initThreadId("t1");
      await orch.hydrationPromise;

      await orch.submit({ messages: [] });

      await vi.waitFor(() => expect(tool.execute).toHaveBeenCalledOnce());
      orch.dispose();
    });

    it("a thread switch before activate() drops the join a load held", async () => {
      (client.threads.getState as Mock).mockResolvedValueOnce(breakpointHead);
      listRuns([{ run_id: "run-9" }]);
      mockJoinStream([], Promise.resolve());
      const orch = inactive();
      orch.initThreadId("t1");
      await orch.hydrationPromise;
      listRuns([]);

      orch.switchThread("t2");
      await orch.hydrationPromise;
      orch.activate();
      await flushMicrotasks(20);

      expect(orch.isLoading).toBe(false);
      expect(client.runs.joinStream).not.toHaveBeenCalled();
      orch.dispose();
    });

    it("a load before activate() runs its head's tool calls only once activated", async () => {
      const tool = weatherTool();
      (client.threads.getState as Mock).mockResolvedValue(toolHead);
      mockRunStream(undefined, { ended: Promise.resolve() });
      const orch = inactive({ tools: [tool] });

      orch.initThreadId("t1");
      await orch.hydrationPromise;
      await flushMicrotasks(20);
      expect(tool.execute).not.toHaveBeenCalled();

      orch.activate();
      await vi.waitFor(() => expect(tool.execute).toHaveBeenCalledOnce());
      orch.dispose();
    });

    it("a load before activate() streams the server's queued runs only once activated", async () => {
      listRuns(
        [],
        [
          {
            run_id: "run-p1",
            created_at: "2026-11-11T10:00:01Z",
            kwargs: { input: { messages: [message("first")] } },
          },
        ]
      );
      mockJoinStream([], Promise.resolve());
      const orch = inactive();

      orch.initThreadId("t1");
      await orch.hydrationPromise;
      await flushMicrotasks(20);
      expect(client.runs.joinStream).not.toHaveBeenCalled();

      orch.activate();
      await vi.waitFor(() =>
        expect(client.runs.joinStream).toHaveBeenCalledOnce()
      );
      orch.dispose();
    });

    it.each([
      {
        start: "a submit",
        stream: (orch: StreamOrchestrator<TestState>) =>
          void orch.submit({ messages: [] }),
        runId: "run-1",
      },
      {
        start: "a joinStream()",
        stream: (orch: StreamOrchestrator<TestState>) =>
          void orch.joinStream("run-2"),
        runId: "run-2",
      },
    ])(
      "$start before activate() drops the join a load held, so no older run replays over it",
      async ({ stream, runId }) => {
        listRuns([{ run_id: "run-9" }]);
        const ended = deferred();
        mockJoinStream([], ended.promise);
        mockRunStream(undefined, { ended: ended.promise });
        const onRunEnd = vi.fn();
        const orch = inactive({ onRunEnd });
        orch.initThreadId("t1");
        await orch.hydrationPromise;

        stream(orch);
        orch.activate();
        ended.resolve();

        await vi.waitFor(() => expect(onRunEnd).toHaveBeenCalled());
        await flushMicrotasks(20);
        expect(onRunEnd).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ runId })
        );
        orch.dispose();
      }
    );

    it("a submit before activate() drops the tool calls a load held", async () => {
      const tool = weatherTool();
      (client.threads.getState as Mock).mockResolvedValueOnce(toolHead);
      mockRunStream(undefined, { ended: Promise.resolve() });
      const orch = inactive({ tools: [tool] });
      orch.initThreadId("t1");
      await orch.hydrationPromise;

      const submitted = orch.submit({ messages: [] });
      orch.activate();
      await submitted;

      await flushMicrotasks(20);
      expect(tool.execute).not.toHaveBeenCalled();
      orch.dispose();
    });

    it("activate(), its release and activate() again, as StrictMode runs effects, join a load's held run once and keep it", async () => {
      listRuns([{ run_id: "run-9" }]);
      const ended = deferred();
      mockJoinStream([], ended.promise);
      const orch = inactive();
      orch.initThreadId("t1");
      await orch.hydrationPromise;

      const release = orch.activate();
      release();
      orch.activate();
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(client.runs.joinStream).toHaveBeenCalledOnce();
      expect(orch.isLoading).toBe(true);
      ended.resolve();
      await vi.waitFor(() => expect(orch.isLoading).toBe(false));
      orch.dispose();
    });

    it("runs no pending tool from a load that joins the run answering it", async () => {
      const tool = weatherTool();
      (client.threads.getState as Mock).mockResolvedValueOnce(toolHead);
      listRuns([{ run_id: "run-9" }]);
      mockJoinStream([], Promise.resolve());
      const orch = orchestrator({ tools: [tool] });

      orch.initThreadId("t1");
      await orch.hydrationPromise;
      await vi.waitFor(() => expect(orch.isLoading).toBe(false));
      await flushMicrotasks(20);

      expect(tool.execute).not.toHaveBeenCalled();
      orch.dispose();
    });

    it("runs a load's pending tool once the lookup finds no run going", async () => {
      const tool = weatherTool();
      (client.threads.getState as Mock).mockResolvedValue(toolHead);
      const lookup = deferred();
      lookupUntil(lookup.promise);
      mockRunStream(undefined, { ended: Promise.resolve() });
      const orch = orchestrator({ tools: [tool] });

      orch.initThreadId("t1");
      await stateRead(orch);
      await flushMicrotasks(20);
      expect(tool.execute).not.toHaveBeenCalled();

      lookup.resolve();
      await vi.waitFor(() => expect(tool.execute).toHaveBeenCalledTimes(1));
      orch.dispose();
    });

    it("headUnconfirmed holds until the load's lookup finds no run going", async () => {
      (client.threads.getState as Mock).mockResolvedValue(interruptHead);
      const lookup = deferred();
      lookupUntil(lookup.promise);
      const orch = orchestrator();

      orch.initThreadId("t1");
      await stateRead(orch);
      expect(orch.headUnconfirmed).toBe(true);
      lookup.resolve();
      await orch.hydrationPromise;

      expect(orch.headUnconfirmed).toBe(false);
      orch.dispose();
    });

    it("runsHeadlessTools holds while the page runs a load's headless tool, until the run resuming it starts", async () => {
      let answer!: (result: string) => void;
      const tool: HeadlessToolImplementation<{ city: string }, string> = {
        tool: { name: "get_weather" },
        execute: vi.fn(
          () =>
            new Promise<string>((resolve) => {
              answer = resolve;
            })
        ),
      };
      (client.threads.getState as Mock).mockResolvedValue(toolHead);
      const resumed = deferred();
      mockRunStream([], { ended: resumed.promise });
      const orch = orchestrator({ tools: [tool] });
      orch.initThreadId("t1");
      await vi.waitFor(() => expect(tool.execute).toHaveBeenCalled());
      const answerable: boolean[] = [];
      orch.subscribe(() =>
        answerable.push(orch.isLoading || orch.runsHeadlessTools)
      );

      expect(orch.isLoading).toBe(false);
      expect(orch.runsHeadlessTools).toBe(true);
      answer("sunny");
      await vi.waitFor(() => expect(client.runs.stream).toHaveBeenCalled());

      expect(orch.runsHeadlessTools).toBe(false);
      expect(orch.isLoading).toBe(true);
      expect(answerable).not.toContain(false);
      resumed.resolve();
      orch.dispose();
    });

    it("queues a headless resume behind a run still open instead of interrupting it", async () => {
      let endFirst!: () => void;
      let endResume!: () => void;
      const firstEnded = new Promise<void>((resolve) => {
        endFirst = resolve;
      });
      const resumeEnded = new Promise<void>((resolve) => {
        endResume = resolve;
      });
      let firstSignal!: AbortSignal;
      (client.runs.stream as Mock).mockImplementation(
        (_threadId: string, _assistantId: string, payload: RunsStreamPayload) => {
          firstSignal = payload.signal;
          return {
            async *[Symbol.asyncIterator]() {
              payload.onRunCreated?.({ run_id: "run-1" });
              yield {
                event: "values",
                data: { __interrupt__: toolHead.tasks[0].interrupts },
              };
              await openUntil(payload.signal, firstEnded);
            },
          };
        }
      );
      (client.runs.create as Mock).mockResolvedValue({
        run_id: "run-2",
        created_at: "2026-01-01T00:00:00Z",
      });
      mockJoinStream(
        [{ event: "values", data: { messages: [] } }],
        resumeEnded
      );
      const orch = orchestrator({ tools: [weatherTool()] });
      orch.initThreadId("t1");
      await orch.hydrationPromise;
      const loading: boolean[] = [];
      const answerable: boolean[] = [];
      orch.subscribe(() => {
        loading.push(orch.isLoading);
        answerable.push(orch.isLoading || orch.runsHeadlessTools);
      });

      void orch.submit({ messages: [message("m1")] });
      await vi.waitFor(() =>
        expect(client.runs.create).toHaveBeenCalledWith(
          "t1",
          "test-assistant",
          expect.objectContaining({
            command: expect.objectContaining({
              resume: { "int-1": { "call-1": "sunny" } },
            }),
            multitaskStrategy: "enqueue",
          })
        )
      );

      expect(client.runs.stream).toHaveBeenCalledOnce();
      expect(firstSignal.aborted).toBe(false);
      expect(orch.isLoading).toBe(true);
      expect(orch.runsHeadlessTools).toBe(true);

      endFirst();
      await vi.waitFor(() =>
        expect(client.runs.joinStream).toHaveBeenCalledWith(
          "t1",
          "run-2",
          expect.anything()
        )
      );
      await vi.waitFor(() => expect(orch.isLoading).toBe(true));

      expect(orch.runsHeadlessTools).toBe(false);
      expect(loading).not.toContain(false);
      expect(answerable).not.toContain(false);
      expect(firstSignal.aborted).toBe(false);

      endResume();
      await vi.waitFor(() => expect(orch.isLoading).toBe(false));
      orch.dispose();
    });

    it("runsHeadlessTools holds while a run queued ahead of the resume runs", async () => {
      let answer!: (result: string) => void;
      const tool: HeadlessToolImplementation<{ city: string }, string> = {
        tool: { name: "get_weather" },
        execute: vi.fn(
          () =>
            new Promise<string>((resolve) => {
              answer = resolve;
            })
        ),
      };
      const firstEnded = deferred();
      const secondEnded = deferred();
      const thirdEnded = deferred();
      (client.runs.stream as Mock).mockImplementation(
        (_threadId: string, _assistantId: string, payload: RunsStreamPayload) => ({
          async *[Symbol.asyncIterator]() {
            payload.onRunCreated?.({ run_id: "run-1" });
            yield {
              event: "values",
              data: { __interrupt__: toolHead.tasks[0].interrupts },
            };
            await openUntil(payload.signal, firstEnded.promise);
          },
        })
      );
      (client.runs.create as Mock)
        .mockResolvedValueOnce({
          run_id: "run-2",
          created_at: "2026-01-01T00:00:00Z",
        })
        .mockResolvedValueOnce({
          run_id: "run-3",
          created_at: "2026-01-01T00:00:01Z",
        });
      (client.runs.joinStream as Mock).mockImplementation(
        (_threadId: string, runId: string, payload: RunsStreamPayload) => ({
          async *[Symbol.asyncIterator]() {
            await openUntil(
              payload.signal,
              runId === "run-2"
                ? secondEnded.promise
                : thirdEnded.promise
            );
            yield* [];
          },
        })
      );
      const orch = orchestrator({ tools: [tool] });
      orch.initThreadId("t1");
      await orch.hydrationPromise;
      void orch.submit({ messages: [message("m1")] });
      await vi.waitFor(() => expect(tool.execute).toHaveBeenCalled());
      await orch.submit({ messages: [message("m2")] });
      await vi.waitFor(() => expect(client.runs.create).toHaveBeenCalledTimes(1));
      expect(
        (client.runs.create as Mock).mock.calls[0][2].multitaskStrategy
      ).toBe("enqueue");
      const answerable: boolean[] = [];
      orch.subscribe(() =>
        answerable.push(orch.isLoading || orch.runsHeadlessTools)
      );

      answer("sunny");
      await vi.waitFor(() => expect(client.runs.create).toHaveBeenCalledTimes(2));

      expect(
        (client.runs.create as Mock).mock.calls[1][2].command
      ).toBeDefined();
      expect(
        (client.runs.create as Mock).mock.calls[1][2].multitaskStrategy
      ).toBe("enqueue");
      expect(orch.runsHeadlessTools).toBe(true);

      firstEnded.resolve();
      await vi.waitFor(() =>
        expect(client.runs.joinStream).toHaveBeenCalledTimes(1)
      );
      await vi.waitFor(() => expect(orch.isLoading).toBe(true));

      expect(orch.runsHeadlessTools).toBe(true);
      expect(answerable).not.toContain(false);

      secondEnded.resolve();
      await vi.waitFor(() =>
        expect(client.runs.joinStream).toHaveBeenCalledTimes(2)
      );
      await vi.waitFor(() => expect(orch.isLoading).toBe(true));

      expect(orch.runsHeadlessTools).toBe(false);
      expect(answerable).not.toContain(false);
      expect(
        (client.runs.joinStream as Mock).mock.calls[1][1]
      ).toBe("run-3");

      thirdEnded.resolve();
      await vi.waitFor(() => expect(orch.isLoading).toBe(false));
      expect(orch.runsHeadlessTools).toBe(false);
      orch.dispose();
    });

    it("a queued headless resume dropped by a thread switch stops counting as running", async () => {
      let answer!: (result: string) => void;
      const tool: HeadlessToolImplementation<{ city: string }, string> = {
        tool: { name: "get_weather" },
        execute: vi.fn(
          () =>
            new Promise<string>((resolve) => {
              answer = resolve;
            })
        ),
      };
      const firstEnded = deferred();
      (client.runs.stream as Mock).mockImplementation(
        (_threadId: string, _assistantId: string, payload: RunsStreamPayload) => ({
          async *[Symbol.asyncIterator]() {
            payload.onRunCreated?.({ run_id: "run-1" });
            yield {
              event: "values",
              data: { __interrupt__: toolHead.tasks[0].interrupts },
            };
            await openUntil(payload.signal, firstEnded.promise);
          },
        })
      );
      (client.runs.create as Mock).mockResolvedValue({
        run_id: "run-2",
        created_at: "2026-01-01T00:00:00Z",
      });
      const orch = orchestrator({ tools: [tool] });
      orch.initThreadId("t1");
      await orch.hydrationPromise;
      void orch.submit({ messages: [message("m1")] });
      await vi.waitFor(() => expect(tool.execute).toHaveBeenCalled());

      answer("sunny");
      await vi.waitFor(() => expect(client.runs.create).toHaveBeenCalledOnce());
      expect(orch.runsHeadlessTools).toBe(true);
      expect(orch.isLoading).toBe(true);

      orch.switchThread("t2");
      await orch.hydrationPromise;
      await vi.waitFor(() =>
        expect(client.runs.cancel).toHaveBeenCalledWith("t1", "run-2")
      );

      orch.switchThread("t1");
      await orch.hydrationPromise;
      expect(orch.runsHeadlessTools).toBe(false);
      expect(orch.isLoading).toBe(false);
      orch.dispose();
    });

    it("runsHeadlessTools doesn't count a headless tool back on its thread once it answered after a switch", async () => {
      let answer!: (result: string) => void;
      const tool: HeadlessToolImplementation<{ city: string }, string> = {
        tool: { name: "get_weather" },
        execute: vi.fn(
          () =>
            new Promise<string>((resolve) => {
              answer = resolve;
            })
        ),
      };
      (client.threads.getState as Mock)
        .mockResolvedValueOnce(toolHead)
        .mockResolvedValue(createThreadState({ messages: [] }));
      const orch = orchestrator({ tools: [tool] });
      orch.initThreadId("t1");
      await vi.waitFor(() => expect(tool.execute).toHaveBeenCalled());
      orch.switchThread("t2");
      await orch.hydrationPromise;
      answer("sunny");
      await flushMicrotasks(20);

      orch.switchThread("t1");
      await orch.hydrationPromise;
      expect(client.runs.stream).not.toHaveBeenCalled();
      expect(orch.runsHeadlessTools).toBe(false);
      orch.dispose();
    });

    it("runsHeadlessTools counts the headless tools a load holds for activate()", async () => {
      (client.threads.getState as Mock).mockResolvedValue(toolHead);
      const orch = inactive({
        tools: [
          {
            tool: { name: "get_weather" },
            execute: () => new Promise<never>(() => {}),
          },
        ],
      });

      orch.initThreadId("t1");
      await orch.hydrationPromise;

      expect(orch.isLoading).toBe(false);
      expect(orch.runsHeadlessTools).toBe(true);
      orch.dispose();
    });

    it("activate() tells subscribers it runs the headless tools a load held", async () => {
      (client.threads.getState as Mock).mockResolvedValue(toolHead);
      const orch = inactive({
        tools: [
          {
            tool: { name: "get_weather" },
            execute: () => new Promise<never>(() => {}),
          },
        ],
      });
      orch.initThreadId("t1");
      await orch.hydrationPromise;
      const seen: boolean[] = [];
      orch.subscribe(() => seen.push(orch.runsHeadlessTools));

      orch.activate();

      expect(seen).toContain(true);
      orch.dispose();
    });

    it.each([
      { head: ["m1", "q1"], shows: "shows", newTurnAfter: undefined },
      { head: ["m1"], shows: "doesn't show", newTurnAfter: "m1" },
    ])(
      "names the last message before a run a load joins when the head read $shows the run's input",
      async ({ head, newTurnAfter }) => {
        (client.threads.getState as Mock).mockResolvedValue(
          createThreadState({ messages: head.map(message) })
        );
        listRuns([
          {
            run_id: "run-9",
            kwargs: { input: { messages: [message("q1")] } },
          },
        ]);
        mockJoinStream();
        const orch = orchestrator();

        orch.initThreadId("t1");
        await vi.waitFor(() => expect(client.runs.joinStream).toHaveBeenCalled());

        expect(orch.isLoading).toBe(true);
        expect(orch.newTurnAfter).toBe(newTurnAfter);
        await orch.stop({ cancel: false });
        orch.dispose();
      }
    );

    it("runs no pending tool from a load begun while a run streamed", async () => {
      const tool = weatherTool();
      const ended = deferred();
      mockJoinStream([], ended.promise);
      const orch = orchestrator({ tools: [tool] });
      orch.initThreadId("t1");
      await orch.hydrationPromise;
      void orch.joinStream("run-1");
      await vi.waitFor(() => expect(orch.isLoading).toBe(true));
      const read = deferred();
      (client.threads.getState as Mock).mockReturnValueOnce(
        read.promise.then(() => toolHead)
      );

      const reload = orch.hydrate();
      ended.resolve();
      await vi.waitFor(() => expect(orch.isLoading).toBe(false));
      read.resolve();
      await reload;
      await flushMicrotasks(20);

      expect(tool.execute).not.toHaveBeenCalled();
      orch.dispose();
    });

    it("respond() during a load's lookup answers the head's interrupt once the lookup finds no run", async () => {
      (client.threads.getState as Mock).mockResolvedValue(interruptHead);
      const lookup = deferred();
      lookupUntil(lookup.promise);
      mockRunStream(undefined, { ended: Promise.resolve() });
      const orch = orchestrator();
      orch.initThreadId("t1");
      await stateRead(orch);

      const answer = orch.respond("yes");
      lookup.resolve();
      await answer;

      expect((client.runs.stream as Mock).mock.calls[0][2]).toMatchObject({
        command: { resume: { "int-1": "yes" } },
      });
      orch.dispose();
    });

    it("respond() during a load's lookup also waits for a reload begun meanwhile", async () => {
      (client.threads.getState as Mock).mockResolvedValue(interruptHead);
      const first = deferred();
      lookupUntil(first.promise);
      mockRunStream(undefined, { ended: Promise.resolve() });
      const orch = orchestrator();
      orch.initThreadId("t1");
      await stateRead(orch);

      const answer = orch.respond("yes");
      const second = deferred();
      lookupUntil(second.promise);
      void orch.hydrate();
      await vi.waitFor(() => expect(client.runs.list).toHaveBeenCalled());
      first.resolve();
      await flushMicrotasks(20);
      expect(client.runs.stream).not.toHaveBeenCalled();

      second.resolve();
      await answer;
      expect((client.runs.stream as Mock).mock.calls[0][2]).toMatchObject({
        command: { resume: { "int-1": "yes" } },
      });
      orch.dispose();
    });

    it("respond() during a load's lookup answers nothing once disposed", async () => {
      (client.threads.getState as Mock).mockResolvedValue(interruptHead);
      const lookup = deferred();
      lookupUntil(lookup.promise);
      mockRunStream(undefined, { ended: Promise.resolve() });
      const orch = orchestrator();
      orch.initThreadId("t1");
      await stateRead(orch);

      const answer = orch.respond("yes");
      orch.dispose();
      lookup.resolve();

      await expect(answer).rejects.toThrow(
        "The thread closed or changed while respond() waited for its interrupt."
      );
      expect(client.runs.stream).not.toHaveBeenCalled();
    });

    it("respond() during a load's lookup answers nothing once the thread switches", async () => {
      (client.threads.getState as Mock).mockResolvedValue(interruptHead);
      const lookup = deferred();
      lookupUntil(lookup.promise);
      mockRunStream(undefined, { ended: Promise.resolve() });
      const orch = orchestrator();
      orch.initThreadId("t1");
      await stateRead(orch);

      const answer = orch.respond("yes");
      orch.switchThread("t2");
      lookup.resolve();

      await expect(answer).rejects.toThrow(
        "The thread closed or changed while respond() waited for its interrupt."
      );
      await orch.hydrationPromise;
      expect(client.runs.stream).not.toHaveBeenCalled();
      orch.dispose();
    });

    it("shows the breakpoint a run started during a load ends at, before the load's lookup answers", async () => {
      (client.threads.getState as Mock).mockResolvedValue(breakpointHead);
      const lookup = deferred();
      lookupUntil(lookup.promise);
      const orch = orchestrator();
      orch.initThreadId("t1");
      await stateRead(orch);

      mockRunStream(undefined, { ended: Promise.resolve() });
      await orch.submit({ messages: [] });

      expect(orch.interrupts).toEqual([{ when: "breakpoint" }]);
      lookup.resolve();
      await orch.hydrationPromise;
      orch.dispose();
    });

    it("gives up on a run lookup after 10 s and shows the head's breakpoint", async () => {
      vi.useFakeTimers();
      try {
        (client.threads.getState as Mock).mockResolvedValue(breakpointHead);
        (client.runs.list as Mock).mockImplementation(
          (_threadId: string, options: { signal: AbortSignal }) =>
            openUntil(options.signal)
        );
        const orch = orchestrator();

        orch.initThreadId("t1");
        await vi.advanceTimersByTimeAsync(9_999);
        expect(orch.interrupts).toEqual([]);
        await vi.advanceTimersByTimeAsync(1);
        await orch.hydrationPromise;

        expect(orch.interrupts).toEqual([{ when: "breakpoint" }]);
        orch.dispose();
      } finally {
        vi.useRealTimers();
      }
    });

    describe("run lookups sent with the read and after it", () => {
      const going = { run_id: "run-9" };
      const queued = {
        run_id: "run-p1",
        created_at: "2026-11-11T10:00:01Z",
        kwargs: { input: { messages: [message("next")] } },
      };

      function open({
        head = createThreadState({ messages: [] }),
        withRead,
        afterRead,
        pending = [],
        fails = false,
        active = true,
      }: {
        head?: unknown;
        withRead: unknown[] | "hangs" | Promise<unknown[]>;
        afterRead: unknown[];
        pending?: unknown[];
        fails?: boolean;
        active?: boolean;
      }) {
        const landing = deferred();
        const answer = deferred();
        let landed = false;
        (client.threads.getState as Mock).mockReturnValueOnce(
          landing.promise.then(() => {
            if (fails) throw new Error("unavailable");
            return head;
          })
        );
        (client.runs.list as Mock).mockImplementation(
          (
            threadId: string,
            options: { status: string; signal: AbortSignal }
          ) => {
            if (threadId !== "t1") return Promise.resolve([]);
            if (options.status !== "running") return Promise.resolve(pending);
            if (landed) return answer.promise.then(() => afterRead);
            return withRead === "hangs"
              ? openUntil(options.signal)
              : Promise.resolve(withRead);
          }
        );
        const orch = active ? orchestrator() : inactive();
        orch.initThreadId("t1");
        return {
          orch,
          land: () => {
            landed = true;
            landing.resolve();
          },
          answer: answer.resolve,
        };
      }

      const joined = () =>
        (client.runs.joinStream as Mock).mock.calls.map(([, runId]) => runId);

      it("joins a run going on the thread once the read and the lookup sent with it answer", async () => {
        const ended = deferred();
        mockJoinStream([], ended.promise);
        const { orch, land, answer } = open({
          withRead: [going],
          afterRead: [going],
        });

        land();
        await vi.waitFor(() =>
          expect(client.runs.joinStream).toHaveBeenCalledExactlyOnceWith(
            "t1",
            "run-9",
            expect.objectContaining({ lastEventId: "-1", checkpointId: "cp1" })
          )
        );
        answer();
        await orch.hydrationPromise;
        ended.resolve();
        await vi.waitFor(() => expect(orch.isLoading).toBe(false));

        expect(joined()).toEqual(["run-9"]);
        orch.dispose();
      });

      it("holds the join until activate() when both answer before it, without waiting for the lookup after the read", async () => {
        mockJoinStream([], Promise.resolve());
        const { orch, land } = open({
          withRead: [going],
          afterRead: [going],
          active: false,
        });
        const loading: boolean[] = [];
        orch.subscribe(() => loading.push(orch.isLoading));

        land();
        await vi.waitFor(() => expect(loading).toContain(true));
        expect(joined()).toEqual([]);
        orch.activate();

        await vi.waitFor(() => expect(joined()).toEqual(["run-9"]));
        orch.dispose();
      });

      it("drops the join it held before activate() once the lookup after the read finds no run going", async () => {
        mockJoinStream([], Promise.resolve());
        const { orch, land, answer } = open({
          withRead: [going],
          afterRead: [],
          active: false,
        });

        land();
        await vi.waitFor(() => expect(orch.isLoading).toBe(true));
        answer();
        await orch.hydrationPromise;
        orch.activate();
        await flushMicrotasks(20);

        expect(orch.isLoading).toBe(false);
        expect(joined()).toEqual([]);
        orch.dispose();
      });

      function reloadedBeforeActivate(afterReload: unknown[]) {
        mockJoinStream([], Promise.resolve());
        (client.threads.getState as Mock).mockResolvedValue(
          createThreadState({ messages: [] })
        );
        const afterFirstRead = deferred();
        const runningLists = [
          () => Promise.resolve([going]),
          () => afterFirstRead.promise.then(() => []),
          () => Promise.resolve(afterReload),
        ];
        let listed = 0;
        (client.runs.list as Mock).mockImplementation(
          (_threadId: string, options: { status: string }) =>
            options.status === "running"
              ? runningLists[listed++]()
              : Promise.resolve([])
        );
        const orch = inactive();
        orch.initThreadId("t1");
        return {
          orch,
          reload: async () => {
            await vi.waitFor(() => expect(listed).toBe(2));
            await orch.hydrate("t1");
          },
          firstLoadFindsNoRun: afterFirstRead.resolve,
        };
      }

      it("keeps the join a reload holds when the first load's lookup after the read finds no run going", async () => {
        const { orch, reload, firstLoadFindsNoRun } = reloadedBeforeActivate([
          { run_id: "run-10" },
        ]);

        await reload();
        firstLoadFindsNoRun();
        await flushMicrotasks(20);
        orch.activate();

        await vi.waitFor(() => expect(joined()).toEqual(["run-10"]));
        orch.dispose();
      });

      it("tells subscribers once the first load's lookup after the read drops its held join after a reload", async () => {
        const { orch, reload, firstLoadFindsNoRun } = reloadedBeforeActivate([]);
        await reload();
        const loading: boolean[] = [];
        orch.subscribe(() => loading.push(orch.isLoading));

        firstLoadFindsNoRun();

        await vi.waitFor(() => expect(loading.at(-1)).toBe(false));
        orch.activate();
        await flushMicrotasks(20);
        expect(joined()).toEqual([]);
        orch.dispose();
      });

      it.each([
        { started: "after the read", head: createThreadState({ messages: [] }) },
        { started: "while it was read", head: breakpointHead },
      ])(
        "joins a run started $started, which only the lookup after the read lists",
        async ({ head }) => {
          mockJoinStream([], Promise.resolve());
          const { orch, land, answer } = open({
            head,
            withRead: [],
            afterRead: [going],
          });

          land();
          answer();
          await orch.hydrationPromise;
          await vi.waitFor(() => expect(orch.isLoading).toBe(false));

          expect(client.runs.joinStream).toHaveBeenCalledExactlyOnceWith(
            "t1",
            "run-9",
            expect.objectContaining({ lastEventId: "-1", checkpointId: "cp1" })
          );
          orch.dispose();
        }
      );

      it("shows no breakpoint from a read that caught a run the lookup sent with it listed, which ended before the lookup after it", async () => {
        mockJoinStream([], Promise.resolve());
        const { orch, land, answer } = open({
          head: breakpointHead,
          withRead: [going],
          afterRead: [],
        });
        const seen = interruptsOnEveryNotify(orch);

        land();
        await vi.waitFor(() => expect(client.runs.joinStream).toHaveBeenCalled());
        answer();
        await orch.hydrationPromise;
        await vi.waitFor(() => expect(orch.isLoading).toBe(false));

        expect(seen.flat()).toEqual([]);
        expect(orch.interrupts).toEqual([]);
        orch.dispose();
      });

      it("joins no run again whose join ended before the lookup after the read listed it, and streams the queued run", async () => {
        mockJoinStream([], Promise.resolve());
        const { orch, land, answer } = open({
          withRead: [going],
          afterRead: [going],
          pending: [queued],
        });

        land();
        await vi.waitFor(() => expect(client.runs.joinStream).toHaveBeenCalled());
        await vi.waitFor(() => expect(orch.isLoading).toBe(false));
        await flushMicrotasks(20);
        answer();
        await orch.hydrationPromise;
        await vi.waitFor(() => expect(joined()).toEqual(["run-9", "run-p1"]));
        await flushMicrotasks(20);

        expect(joined()).toEqual(["run-9", "run-p1"]);
        orch.dispose();
      });

      it.each([
        { going: "a run going", withRead: [going], expected: ["run-9", "run-p1"] },
        { going: "no run going", withRead: [], expected: ["run-p1"] },
      ])(
        "with $going, streams the server's queued run once, after it",
        async ({ withRead, expected }) => {
          const ended = deferred();
          mockJoinStream([], ended.promise);
          const { orch, land, answer } = open({
            withRead,
            afterRead: withRead,
            pending: [queued],
          });

          land();
          answer();
          await orch.hydrationPromise;
          ended.resolve();
          await vi.waitFor(() => expect(joined()).toEqual(expected));
          await vi.waitFor(() => expect(orch.isLoading).toBe(false));
          await flushMicrotasks(20);

          expect(joined()).toEqual(expected);
          orch.dispose();
        }
      );

      it("joins no run again that the lookup after the read joined, when the one sent with it lists it later", async () => {
        mockJoinStream([], Promise.resolve());
        const listed = deferred();
        const { orch, land, answer } = open({
          withRead: listed.promise.then(() => [going]),
          afterRead: [going],
        });

        land();
        answer();
        await orch.hydrationPromise;
        await vi.waitFor(() => expect(client.runs.joinStream).toHaveBeenCalled());
        await vi.waitFor(() => expect(orch.isLoading).toBe(false));
        listed.resolve();
        await flushMicrotasks(20);

        expect(joined()).toEqual(["run-9"]);
        orch.dispose();
      });

      it("keeps a later run's messages, joining nothing, when the lookup sent with the read answers after the one after it", async () => {
        mockJoinStream(
          [{ event: "values", data: { messages: [message("old")] } }],
          Promise.resolve()
        );
        mockRunStream(
          [{ event: "values", data: { messages: [message("new")] } }],
          { ended: Promise.resolve() }
        );
        const listed = deferred();
        const { orch, land, answer } = open({
          withRead: listed.promise.then(() => [going]),
          afterRead: [],
        });
        land();
        answer();
        await orch.hydrationPromise;
        await orch.submit({ messages: [] });
        await vi.waitFor(() => expect(orch.isLoading).toBe(false));

        listed.resolve();
        await flushMicrotasks(20);

        expect(client.runs.joinStream).not.toHaveBeenCalled();
        expect(orch.messages).toEqual([message("new")]);
        orch.dispose();
      });

      it("streams nothing of the thread it left from a run the lookup after the read found while the first join streamed", async () => {
        mockJoinStream([
          { event: "values", data: { messages: [message("from-t1")] } },
        ]);
        const { orch, land, answer } = open({
          withRead: [going],
          afterRead: [{ run_id: "run-10" }],
        });
        land();
        await vi.waitFor(() => expect(joined()).toEqual(["run-9"]));
        answer();
        await orch.hydrationPromise;
        await flushMicrotasks(20);

        orch.switchThread("t2");
        await orch.hydrationPromise;
        await flushMicrotasks(50);

        expect(orch.threadId).toBe("t2");
        expect(joined()).toEqual(["run-9"]);
        expect(orch.messages).toEqual([]);
        expect(orch.isLoading).toBe(false);
        orch.dispose();
      });

      it("keeps the server's queued run queued while the run the lookup after the read found waits for the first join to end", async () => {
        const firstEnds = deferred();
        (client.runs.joinStream as Mock).mockImplementation(
          (_threadId: string, runId: string, payload: RunsStreamPayload) => ({
            async *[Symbol.asyncIterator]() {
              if (runId === "run-9") await firstEnds.promise;
              else await openUntil(payload.signal);
              yield* [];
            },
          })
        );
        const { orch, land, answer } = open({
          withRead: [going],
          afterRead: [{ run_id: "run-10" }],
          pending: [queued],
        });
        land();
        await vi.waitFor(() => expect(joined()).toEqual(["run-9"]));
        answer();
        await orch.hydrationPromise;

        firstEnds.resolve();
        await vi.waitFor(() => expect(joined()).toEqual(["run-9", "run-10"]));
        await flushMicrotasks(50);

        expect(orch.pendingRuns.entries.map((entry) => entry.id)).toEqual([
          "run-p1",
        ]);
        orch.dispose();
      });

      it("asks for only the id and kwargs of the running run, in the lookup sent with the read and the one after it", async () => {
        const ended = deferred();
        mockJoinStream([], ended.promise);
        const { orch, land, answer } = open({
          withRead: [going],
          afterRead: [going],
        });
        land();
        answer();
        await orch.hydrationPromise;

        const running = (client.runs.list as Mock).mock.calls.filter(
          ([, query]) => query.status === "running"
        );
        expect(running.map(([, query]) => query.select)).toEqual([
          ["run_id", "kwargs"],
          ["run_id", "kwargs"],
        ]);
        ended.resolve();
        orch.dispose();
      });

      it("does not open and abort a thread watcher when the early lookup found a running run", async () => {
        const ended = deferred();
        mockJoinStream([], ended.promise);
        const threadStreams = vi.fn(() => openUntil(new AbortController().signal));
        (client.threads as unknown as Record<string, unknown>).joinStream =
          threadStreams;

        const { orch, land, answer } = open({
          withRead: [going],
          afterRead: [going],
        });
        await flushMicrotasks(10);
        land();
        answer();
        await orch.hydrationPromise;
        await flushMicrotasks(20);

        expect(joined()).toEqual(["run-9"]);
        expect(threadStreams).not.toHaveBeenCalled();
        ended.resolve();
        orch.dispose();
      });

      it("hydrate() joins again a run still going after its own stream failed", async () => {
        (client.runs.stream as Mock).mockImplementation(
          (_threadId: string, _assistantId: string, payload: RunsStreamPayload) => ({
            async *[Symbol.asyncIterator]() {
              payload.onRunCreated?.({ run_id: "run-1" });
              yield { event: "metadata", data: { run_id: "run-1" } };
              throw new Error("network dropped");
            },
          })
        );
        mockJoinStream([], Promise.resolve());
        const orch = orchestrator();
        orch.initThreadId("t1");
        await orch.hydrationPromise;
        await orch.submit({ messages: [] }).catch(() => undefined);
        await vi.waitFor(() => expect(orch.isLoading).toBe(false));
        listRuns([{ run_id: "run-1" }]);

        await orch.hydrate();

        await vi.waitFor(() =>
          expect(client.runs.joinStream).toHaveBeenCalledWith(
            "t1",
            "run-1",
            expect.objectContaining({ lastEventId: "-1" })
          )
        );
        orch.dispose();
      });

      it("joins nothing a lookup of the thread it switched from found", async () => {
        mockJoinStream([], Promise.resolve());
        const { orch, land, answer } = open({
          withRead: [going],
          afterRead: [going],
        });

        orch.switchThread("t2");
        land();
        answer();
        await orch.hydrationPromise;
        await flushMicrotasks(20);

        expect(orch.threadId).toBe("t2");
        expect(client.runs.joinStream).not.toHaveBeenCalled();
        orch.dispose();
      });

      it("joins nothing the lookup sent with a read that fails found", async () => {
        const { orch, land, answer } = open({
          withRead: [going],
          afterRead: [going],
          fails: true,
        });

        land();
        answer();
        await orch.hydrationPromise;
        await flushMicrotasks(20);

        expect(orch.error).toBeInstanceOf(Error);
        expect(client.runs.joinStream).not.toHaveBeenCalled();
        orch.dispose();
      });

      it("ends the load on the lookup after the read when the one sent with it hangs", async () => {
        const { orch, land, answer } = open({
          head: breakpointHead,
          withRead: "hangs",
          afterRead: [],
        });
        let settled = false;
        void orch.hydrationPromise.then(() => {
          settled = true;
        });

        land();
        answer();

        await vi.waitFor(() => expect(settled).toBe(true));
        expect(client.runs.joinStream).not.toHaveBeenCalled();
        orch.dispose();
      });
    });

    it("a thread switch shows the new thread loading, with nothing of the last one", async () => {
      (client.threads.getState as Mock)
        .mockResolvedValueOnce(createThreadState({ messages: [message("m1")] }))
        .mockRejectedValueOnce(new Error("unavailable"))
        .mockReturnValueOnce(new Promise(() => {}));
      const orch = orchestrator({
        initialValues: { messages: [message("intro")] },
      });
      orch.initThreadId("t1");
      await orch.hydrationPromise;
      await orch.hydrate();
      expect(orch.messages).toEqual([message("m1")]);
      expect(orch.error).toBeInstanceOf(Error);

      void orch.hydrate("t2");

      expect(orch.messages).toEqual([message("intro")]);
      expect(orch.error).toBeUndefined();
      expect(orch.isThreadLoading).toBe(true);
      orch.dispose();
    });

    it("shows a task error the thread saved as an object as an Error", async () => {
      (client.threads.getState as Mock).mockResolvedValue({
        ...createThreadState({ messages: [] }),
        tasks: [
          {
            id: "task-1",
            name: "agent",
            error: { message: "boom", name: "Error" },
            interrupts: [],
          },
        ],
      });
      const orch = orchestrator();

      orch.initThreadId("t1");
      await orch.hydrationPromise;

      expect(orch.error).toBeInstanceOf(Error);
      expect((orch.error as Error).message).toBe("boom");
      orch.dispose();
    });
  });

  describe("a thread that doesn't exist yet", () => {
    const notFound = () =>
      Object.assign(new Error("HTTP 404: Thread not found"), { status: 404 });

    async function loadMissing(options?: Partial<StreamOrchestratorOptions<TestState>>) {
      (client.threads.getState as Mock).mockRejectedValueOnce(notFound());
      const orch = orchestrator(options);
      orch.initThreadId("t-new");
      await orch.hydrationPromise;
      return orch;
    }

    const streamedOn = (threadId: string) =>
      expect(client.runs.stream).toHaveBeenCalledWith(
        threadId,
        "test-assistant",
        expect.anything()
      );

    it("loads empty with no error, and its first submit's run creates it with its id", async () => {
      mockRunStream(undefined, { ended: Promise.resolve() });
      const onError = vi.fn();
      const onThreadId = vi.fn();
      const orch = await loadMissing({ onError, onThreadId });

      expect(orch.messages).toEqual([]);
      expect(orch.isThreadLoading).toBe(false);
      expect(orch.error).toBeUndefined();
      expect(client.runs.list).toHaveBeenCalledExactlyOnceWith(
        "t-new",
        expect.objectContaining({ status: "running" })
      );

      await orch.submit({ messages: [] }, { metadata: { from: "chat" } });
      await orch.submit({ messages: [] });

      expect(client.threads.create).not.toHaveBeenCalled();
      const [first, second] = (client.runs.stream as Mock).mock.calls;
      expect(first).toEqual([
        "t-new",
        "test-assistant",
        expect.objectContaining({
          ifNotExists: "create",
          metadata: { from: "chat" },
        }),
      ]);
      expect(second[0]).toBe("t-new");
      expect(second[2].ifNotExists).toBeUndefined();
      expect(onError).not.toHaveBeenCalled();
      expect(onThreadId).not.toHaveBeenCalled();
      orch.dispose();
    });

    it("a submit right after switching to it waits for its load, then its run creates it", async () => {
      let load!: (error: unknown) => void;
      (client.threads.getState as Mock)
        .mockResolvedValueOnce(createThreadState({ messages: [message("m1")] }))
        .mockReturnValueOnce(
          new Promise((_, reject) => {
            load = reject;
          })
        );
      mockRunStream(undefined, { ended: Promise.resolve() });
      const orch = orchestrator();
      orch.initThreadId("t1");
      await orch.hydrationPromise;

      void orch.hydrate("t-new");
      const submitted = orch.submit({ messages: [] });
      await flushMicrotasks(10);
      expect(client.runs.stream).not.toHaveBeenCalled();

      load(notFound());
      await submitted;
      expect(client.threads.create).not.toHaveBeenCalled();
      expect(client.runs.stream).toHaveBeenCalledExactlyOnceWith(
        "t-new",
        "test-assistant",
        expect.objectContaining({ ifNotExists: "create" })
      );
      orch.dispose();
    });

    it("a submit made while the first one's run creates it is queued on the server once that run exists", async () => {
      const created = deferred();
      (client.runs.create as Mock).mockResolvedValueOnce({
        run_id: "run-2",
        created_at: new Date().toISOString(),
      });
      mockRunStream(undefined, { created: created.promise });
      mockJoinStream([], Promise.resolve());
      const orch = await loadMissing();

      void orch.submit({ messages: [] });
      await vi.waitFor(() => expect(client.runs.stream).toHaveBeenCalled());
      const queued = orch.submit({ messages: [] });
      await flushMicrotasks(10);
      expect(client.runs.create).not.toHaveBeenCalled();

      created.resolve();
      await queued;
      expect(client.threads.create).not.toHaveBeenCalled();
      expect(client.runs.create).toHaveBeenCalledWith(
        "t-new",
        "test-assistant",
        expect.objectContaining({ ifNotExists: undefined })
      );
      orch.dispose();
    });

    it("a run the server refuses shows the error, and the next submit's run creates it", async () => {
      const refused = Object.assign(new Error("HTTP 403: Forbidden"), {
        status: 403,
      });
      (client.runs.stream as Mock).mockReturnValueOnce({
        [Symbol.asyncIterator]: () => ({ next: () => Promise.reject(refused) }),
      });
      const onError = vi.fn();
      const orch = await loadMissing({ onError });
      (client.threads.getState as Mock).mockRejectedValueOnce(notFound());

      await orch.submit({ messages: [] });
      expect(orch.error).toBe(refused);
      expect(onError).toHaveBeenCalledWith(refused, undefined);

      mockRunStream(undefined, { ended: Promise.resolve() });
      await orch.submit({ messages: [] });
      expect(client.threads.create).not.toHaveBeenCalled();
      expect((client.runs.stream as Mock).mock.calls[1]).toEqual([
        "t-new",
        "test-assistant",
        expect.objectContaining({ ifNotExists: "create" }),
      ]);
      orch.dispose();
    });

    it("shows its first submit's input before its run creates it", async () => {
      const created = deferred();
      mockRunStream(undefined, {
        created: created.promise,
        ended: Promise.resolve(),
      });
      const orch = await loadMissing();

      const submitted = orch.submit({ messages: [message("hi")] });
      await vi.waitFor(() => expect(client.runs.stream).toHaveBeenCalled());

      expect(orch.messages.map(({ id }) => id)).toEqual(["hi"]);
      created.resolve();
      await submitted;
      orch.dispose();
    });

    it("a switch away while its run creates it shows nothing of that submit", async () => {
      const created = deferred();
      mockRunStream(undefined, { created: created.promise });
      const orch = await loadMissing();
      const submitted = orch.submit({ messages: [message("hi")] });
      await vi.waitFor(() => expect(client.runs.stream).toHaveBeenCalled());

      await orch.hydrate("t1");
      created.resolve();
      await submitted;

      expect(orch.threadId).toBe("t1");
      expect(orch.messages).toEqual([]);
      orch.dispose();
    });

    it("switching back while its run creates it loads it again", async () => {
      const created = deferred();
      mockRunStream(undefined, { created: created.promise });
      const orch = await loadMissing();
      const submitted = orch.submit({ messages: [] });
      await vi.waitFor(() => expect(client.runs.stream).toHaveBeenCalled());
      (client.threads.getState as Mock)
        .mockResolvedValueOnce(createThreadState({ messages: [message("m1")] }))
        .mockReturnValueOnce(new Promise(() => {}));

      await orch.hydrate("t1");
      void orch.hydrate("t-new");

      expect(orch.messages).toEqual([]);
      expect(orch.isThreadLoading).toBe(true);
      expect(client.threads.getState).toHaveBeenLastCalledWith("t-new");
      created.resolve();
      await submitted;
      orch.dispose();
    });

    it("isn't created by its run once a read finds it, as after another client created it", async () => {
      mockRunStream(undefined, { ended: Promise.resolve() });
      const orch = await loadMissing();

      await orch.hydrate();
      await orch.submit({ messages: [] });

      streamedOn("t-new");
      expect(
        (client.runs.stream as Mock).mock.calls[0][2].ifNotExists
      ).toBeUndefined();
      orch.dispose();
    });

    it("hydrate() of a thread deleted since shows it empty, over what its last run streamed", async () => {
      mockRunStream(
        [{ event: "values", data: { messages: [message("streamed")] } }],
        { ended: Promise.resolve() }
      );
      const orch = orchestrator();
      orch.initThreadId("t1");
      await orch.hydrationPromise;
      await orch.submit({ messages: [] });
      expect(orch.messages).toEqual([message("streamed")]);
      const lookups = (client.runs.list as Mock).mock.calls.length;

      (client.threads.getState as Mock).mockRejectedValueOnce(notFound());
      await orch.hydrate();

      expect(orch.messages).toEqual([]);
      expect(orch.error).toBeUndefined();
      expect(client.runs.list).toHaveBeenCalledTimes(lookups);
      orch.dispose();
    });
  });

  describe("threadCache", () => {
    const cache = new ThreadCache();
    beforeEach(() => cache.clear());

    const head = (checkpointId: string, ids: string[]) => ({
      ...createThreadState({ messages: ids.map(message) }),
      checkpoint: {
        thread_id: "t1",
        checkpoint_id: checkpointId,
        checkpoint_ns: "",
        checkpoint_map: null,
      },
    });

    const paused = (
      interrupts: Array<{ id: string; value: unknown }>,
      error: string | null = null
    ) => ({
      ...head("cp1", ["m1"]),
      next: ["tools"],
      tasks: [{ id: "task-1", name: "tools", error, interrupts }],
    });

    /** Serves `server()` as the thread's state, each read held until `gate`. */
    function serve(
      server: () => Record<string, unknown> | Error,
      gate?: Promise<void>
    ) {
      (client.threads.getState as Mock)
        .mockClear()
        .mockImplementation(async () => {
          await gate;
          const state = server();
          if (state instanceof Error) throw state;
          return state;
        });
    }

    async function visit(
      options?: Partial<StreamOrchestratorOptions<TestState>>
    ) {
      const orch = orchestrator({ threadCache: cache, ...options });
      orch.initThreadId("t1");
      await orch.hydrationPromise;
      orch.dispose();
    }

    it("shows a thread opened again at once, then what its read finds", async () => {
      serve(() => head("cp1", ["m1", "m2"]));
      await visit();
      const read = deferred();
      serve(() => head("cp2", ["m1", "m3"]), read.promise);

      const orch = orchestrator({ threadCache: cache });
      orch.initThreadId("t1");

      expect(orch.isThreadLoading).toBe(false);
      expect(orch.messages).toEqual([message("m1"), message("m2")]);
      read.resolve();
      await orch.hydrationPromise;
      expect(orch.messages).toEqual([message("m1"), message("m3")]);
      expect(client.threads.getState).toHaveBeenCalledTimes(1);
      orch.dispose();
    });

    it("shows no interrupt and runs no tool call of the cached head, which a run elsewhere answered since", async () => {
      const execute = vi.fn().mockResolvedValue("sunny");
      serve(() =>
        paused([
          {
            id: "int-1",
            value: {
              type: "tool",
              toolCall: { id: "call-1", name: "get_weather", args: {} },
            },
          },
          { id: "int-2", value: { question: "approve?" } },
        ])
      );
      await visit({ tools: [] });
      const read = deferred();
      serve(() => head("cp2", ["m1", "m2"]), read.promise);

      const orch = orchestrator({
        threadCache: cache,
        tools: [{ tool: { name: "get_weather" }, execute }],
      });
      orch.initThreadId("t1");
      await flushMicrotasks(20);
      expect(orch.messages).toEqual([message("m1")]);
      expect(orch.interrupts).toEqual([]);
      read.resolve();
      await orch.hydrationPromise;
      await flushMicrotasks(20);

      expect(orch.messages).toEqual([message("m1"), message("m2")]);
      expect(orch.interrupts).toEqual([]);
      expect(execute).not.toHaveBeenCalled();
      orch.dispose();
    });

    it("shows the cached head's interrupt once the load finds it still waiting and no run going", async () => {
      const waiting = paused([{ id: "int-1", value: { question: "approve?" } }]);
      serve(() => waiting);
      await visit();
      const lookup = deferred();
      lookupUntil(lookup.promise);

      const orch = orchestrator({ threadCache: cache });
      orch.initThreadId("t1");
      await stateRead(orch);
      expect(orch.interrupts).toEqual([]);
      lookup.resolve();
      await orch.hydrationPromise;

      expect(orch.interrupts.map((interrupt) => interrupt.id)).toEqual([
        "int-1",
      ]);
      orch.dispose();
    });

    it("keeps the cached head unconfirmed when a stream begun during the load ends before its read", async () => {
      serve(() => paused([{ id: "int-1", value: { question: "approve?" } }]));
      await visit();
      const read = deferred();
      serve(() => head("cp2", ["m1", "m2"]), read.promise);
      (client.runs.joinStream as Mock).mockImplementation(() => ({
        [Symbol.asyncIterator]: () => ({
          next: () =>
            Promise.reject(Object.assign(new Error("HTTP 404"), { status: 404 })),
        }),
      }));

      const orch = orchestrator({ threadCache: cache });
      orch.initThreadId("t1");
      await orch.joinStream("stale").catch(() => undefined);
      await flushMicrotasks(20);
      expect(orch.interrupts).toEqual([]);
      read.resolve();
      await orch.hydrationPromise;

      expect(orch.interrupts).toEqual([]);
      orch.dispose();
    });

    it("hides a task error of the cached head until the read shows it still failed", async () => {
      const failed = paused([], "boom");
      serve(() => failed);
      await visit();
      const read = deferred();
      serve(() => failed, read.promise);

      const orch = orchestrator({ threadCache: cache });
      orch.initThreadId("t1");
      expect(orch.error).toBeUndefined();
      read.resolve();
      await orch.hydrationPromise;

      expect(orch.error).toBe("boom");
      orch.dispose();
    });

    it("joins a run started since from the checkpoint it read, not the cached one", async () => {
      serve(() => head("cp1", ["m1"]));
      await visit();
      serve(() => head("cp2", ["m1", "m2"]));
      listRuns([{ run_id: "run-9" }]);
      mockJoinStream([], Promise.resolve());

      const orch = orchestrator({ threadCache: cache });
      orch.initThreadId("t1");
      await orch.hydrationPromise;

      expect(client.runs.joinStream).toHaveBeenCalledExactlyOnceWith(
        "t1",
        "run-9",
        expect.objectContaining({ checkpointId: "cp2" })
      );
      orch.dispose();
    });

    it("rebuilds the subagents of a cached thread once its read lands", async () => {
      serve(() => ({
        ...head("cp1", []),
        values: createSubagentStateValues(),
      }));
      const options = {
        threadCache: cache,
        filterSubagentMessages: true,
        subagentToolNames: ["task"],
      };
      await visit(options);

      const orch = orchestrator(options);
      orch.initThreadId("t1");
      // As a binding does on its first render, while the load runs.
      orch.reconstructSubagentsIfNeeded();
      await orch.hydrationPromise;

      expect([...orch.subagents.keys()]).toEqual(["task-1"]);
      orch.dispose();
    });

    it.each([403, 404])(
      "a read refused with %i takes the cached thread off the screen and out of the cache",
      async (status) => {
        serve(() => head("cp1", ["m1"]));
        await visit();
        serve(() => Object.assign(new Error(`HTTP ${status}`), { status }));

        const orch = orchestrator({ threadCache: cache });
        orch.initThreadId("t1");
        expect(orch.messages).toEqual([message("m1")]);
        await orch.hydrationPromise;

        expect(orch.messages).toEqual([]);
        expect(cache.bytes).toBe(0);
        orch.dispose();
      }
    );

    it("a failed hydrate() during a cached load takes the cached thread off the screen, running none of its tool calls", async () => {
      const execute = vi.fn().mockResolvedValue("sunny");
      serve(() =>
        paused([
          {
            id: "int-1",
            value: {
              type: "tool",
              toolCall: { id: "call-1", name: "get_weather", args: {} },
            },
          },
        ])
      );
      await visit({ tools: [] });
      const first = deferred();
      (client.threads.getState as Mock)
        .mockReset()
        .mockImplementationOnce(() => first.promise.then(() => head("cp1", ["m1"])))
        .mockRejectedValueOnce(Object.assign(new Error("HTTP 503"), { status: 503 }));

      const orch = orchestrator({
        threadCache: cache,
        tools: [{ tool: { name: "get_weather" }, execute }],
      });
      orch.initThreadId("t1");
      await orch.hydrate();
      await flushMicrotasks(20);

      expect(orch.messages).toEqual([]);
      expect(execute).not.toHaveBeenCalled();
      first.resolve();
      await orch.hydrationPromise;
      orch.dispose();
    });

    it("stores nothing a stream reads once it is disposed", async () => {
      serve(() => head("cp1", ["m1"]));
      const orch = orchestrator({ threadCache: cache });
      orch.initThreadId("t1");
      await orch.hydrationPromise;
      cache.clear();
      orch.dispose();

      await orch.hydrate();

      expect(cache.bytes).toBe(0);
    });

    it("keeps a read that lands after the cache was cleared out of it", async () => {
      serve(() => head("cp1", ["m1"]));
      await visit();
      const read = deferred();
      serve(() => head("cp2", ["m1", "m2"]), read.promise);

      const orch = orchestrator({ threadCache: cache });
      orch.initThreadId("t1");
      cache.clear();
      read.resolve();
      await orch.hydrationPromise;

      expect(cache.bytes).toBe(0);
      orch.dispose();
    });

    it("drops a thread from the cache while a run streams on it, and keeps the read after the run", async () => {
      serve(() => head("cp1", ["m1"]));
      const orch = orchestrator({ threadCache: cache });
      orch.initThreadId("t1");
      await orch.hydrationPromise;
      const ended = deferred();
      mockJoinStream([], ended.promise);

      const joined = orch.joinStream("run-1");
      await vi.waitFor(() => expect(orch.isLoading).toBe(true));
      expect(cache.bytes).toBe(0);
      serve(() => head("cp2", ["m1", "m2"]));
      ended.resolve();
      await joined;
      await vi.waitFor(() => expect(cache.bytes).toBeGreaterThan(0));
      orch.dispose();

      const again = orchestrator({ threadCache: cache });
      again.initThreadId("t1");
      expect(again.messages).toEqual([message("m1"), message("m2")]);
      again.dispose();
    });

    it("keeps a read out of the cache when a run began while it was in flight", async () => {
      const read = deferred();
      serve(() => head("cp1", ["m1"]), read.promise);
      mockJoinStream([], new Promise(() => {}));
      const orch = orchestrator({ threadCache: cache });
      orch.initThreadId("t1");

      void orch.joinStream("run-1");
      await vi.waitFor(() => expect(orch.isLoading).toBe(true));
      read.resolve();
      await orch.hydrationPromise;

      expect(cache.bytes).toBe(0);
      orch.dispose();
    });

    it("keeps a read begun while a run streams out of the cache", async () => {
      serve(() => head("cp1", ["m1"]));
      const orch = orchestrator({ threadCache: cache });
      orch.initThreadId("t1");
      await orch.hydrationPromise;
      mockJoinStream([], new Promise(() => {}));
      void orch.joinStream("run-1");
      await vi.waitFor(() => expect(orch.isLoading).toBe(true));

      await orch.hydrate();

      expect(cache.bytes).toBe(0);
      orch.dispose();
    });

    it("keeps the reads of engines that load other state keys or history apart", async () => {
      serve(() => head("cp1", ["m1"]));
      await visit({ stateKeys: [] });

      for (const options of [{}, { stateKeys: [], fetchStateHistory: true }]) {
        const orch = orchestrator({ threadCache: cache, ...options });
        orch.initThreadId("t1");
        expect(orch.isThreadLoading).toBe(true);
        orch.dispose();
      }
    });

    it("with history, shows the cached thread and reads the history again", async () => {
      (client.threads.getHistory as Mock).mockResolvedValue([
        head("cp1", ["m1"]),
      ]);
      await visit({ fetchStateHistory: true });
      (client.threads.getHistory as Mock)
        .mockClear()
        .mockResolvedValue([head("cp2", ["m1", "m2"])]);

      const orch = orchestrator({ threadCache: cache, fetchStateHistory: true });
      orch.initThreadId("t1");
      expect(orch.messages).toEqual([message("m1")]);
      await orch.hydrationPromise;

      expect(orch.messages).toEqual([message("m1"), message("m2")]);
      expect(client.threads.getHistory).toHaveBeenCalledTimes(1);
      orch.dispose();
    });
  });

  describe("respond()", () => {
    const pendingState = (...ids: string[]) => ({
      ...createThreadState({ messages: [] }),
      next: ["review"],
      tasks: [
        {
          id: "task-1",
          name: "review",
          interrupts: ids.map((id) => ({ id, value: { question: id } })),
          checkpoint: null,
          state: null,
          error: null,
        },
      ],
    });

    function streamOptions(call = 0) {
      return (client.runs.stream as Mock).mock.calls[call][2];
    }

    it("answers the first interrupt shown, by id", async () => {
      (client.threads.getState as Mock).mockResolvedValue(
        pendingState("i1", "i2")
      );
      mockRunStream(undefined, { ended: Promise.resolve() });
      const orch = orchestrator();
      orch.initThreadId("t1");
      await orch.hydrationPromise;

      await orch.respond("yes");

      expect(streamOptions()).toMatchObject({
        command: { resume: { i1: "yes" } },
        multitaskStrategy: "enqueue",
        strictResume: true,
      });
      orch.dispose();
    });

    it("with strictResume false, asks for no strict check", async () => {
      mockRunStream(undefined, { ended: Promise.resolve() });
      const orch = orchestrator();
      orch.initThreadId("t1");

      await orch.respond("yes", { interruptId: "i1", strictResume: false });

      expect(streamOptions()).toMatchObject({ strictResume: false });
      orch.dispose();
    });

    it("respondAll() sends every answer in one run, with update messages as plain dicts", async () => {
      mockRunStream(undefined, { ended: Promise.resolve() });
      const orch = orchestrator();
      orch.initThreadId("t1");

      await orch.respondAll(
        { i1: "a", i2: "b" },
        { update: { messages: [new HumanMessage({ id: "h1", content: "hi" })] } }
      );

      expect(streamOptions().command).toEqual({
        resume: { i1: "a", i2: "b" },
        update: {
          messages: [expect.objectContaining({ id: "h1", type: "human" })],
        },
        goto: undefined,
      });
      expect(streamOptions().command.update.messages[0]).not.toBeInstanceOf(
        HumanMessage
      );
      orch.dispose();
    });

    it.each([
      { name: "no thread", thread: undefined, error: "No active thread" },
      { name: "no interrupt", thread: "t1", error: "No pending interrupt" },
    ])("throws with $name to answer", async ({ thread, error }) => {
      const orch = orchestrator();
      orch.initThreadId(thread);
      await orch.hydrationPromise;

      await expect(orch.respond("yes")).rejects.toThrow(error);
      expect(client.runs.stream).not.toHaveBeenCalled();
      orch.dispose();
    });

    it("resolves once its run is created, while the run still streams", async () => {
      const created = deferred();
      mockRunStream(undefined, { created: created.promise });
      const orch = orchestrator();
      orch.initThreadId("t1");
      let resolved = false;

      const responded = orch
        .respond("yes", { interruptId: "i1" })
        .then(() => {
          resolved = true;
        });
      await flushMicrotasks(10);
      expect(resolved).toBe(false);

      created.resolve();
      await responded;
      expect(orch.isLoading).toBe(true);
      await orch.stop();
      orch.dispose();
    });

    it("during a run waits in the queue and never interrupts it", async () => {
      mockRunStream([
        { event: "values", data: { messages: [], __interrupt__: [{ id: "i1" }] } },
      ]);
      const orch = orchestrator();
      orch.initThreadId("t1");
      void orch.submit({ messages: [] });
      await vi.waitFor(() => expect(orch.interrupts).toHaveLength(1));

      await orch.respond("ok");

      expect(client.runs.create).toHaveBeenCalledWith(
        "t1",
        "test-assistant",
        expect.objectContaining({
          command: expect.objectContaining({ resume: { i1: "ok" } }),
          multitaskStrategy: "enqueue",
        })
      );
      expect(client.runs.stream).toHaveBeenCalledOnce();
      expect(orch.isLoading).toBe(true);
      await orch.stop();
      orch.dispose();
    });

    it("hides an answered interrupt, and when the queued answer can't be sent, shows it again and rejects", async () => {
      let reject!: (error: Error) => void;
      (client.runs.create as Mock).mockReturnValueOnce(
        new Promise((_resolve, fail) => {
          reject = fail;
        })
      );
      mockRunStream([
        { event: "values", data: { messages: [], __interrupt__: [{ id: "i1" }] } },
      ]);
      const onError = vi.fn();
      const orch = orchestrator({ onError });
      orch.initThreadId("t1");
      void orch.submit({ messages: [] });
      await vi.waitFor(() => expect(orch.interrupts).toHaveLength(1));

      const responded = orch.respond("ok");
      expect(orch.interrupts).toEqual([]);
      expect(orch.interrupt).toBeUndefined();

      reject(new Error("busy"));
      await expect(responded).rejects.toThrow("busy");
      expect(orch.interrupts.map((interrupt) => interrupt.id)).toEqual(["i1"]);
      expect(onError).toHaveBeenCalled();
      await orch.stop();
      orch.dispose();
    });

    it("shows an answered interrupt again once its run ends with it pending", async () => {
      (client.threads.getState as Mock).mockResolvedValue(pendingState("i1"));
      mockRunStream(
        [{ event: "values", data: { messages: [], __interrupt__: [{ id: "i1" }] } }],
        { ended: Promise.resolve() }
      );
      const orch = orchestrator();
      orch.initThreadId("t1");
      await orch.hydrationPromise;

      await orch.respond("not yet");
      await vi.waitFor(() => expect(orch.isLoading).toBe(false));

      expect(orch.interrupts.map((interrupt) => interrupt.id)).toEqual(["i1"]);
      orch.dispose();
    });

    it("when another tab answered first, shows no error, keeps the interrupt hidden and reads the thread", async () => {
      const onError = vi.fn();
      (client.threads.getState as Mock).mockResolvedValue(pendingState("i1"));
      mockRunStream([answeredElsewhere("i1")], { ended: Promise.resolve() });
      const orch = orchestrator({ onError });
      orch.initThreadId("t1");
      await orch.hydrationPromise;
      let read!: (state: unknown) => void;
      (client.threads.getState as Mock).mockReturnValueOnce(
        new Promise((resolve) => {
          read = resolve;
        })
      );

      await orch.respond("yes", { interruptId: "i1" });
      await vi.waitFor(() => expect(orch.isLoading).toBe(false));

      expect(orch.error).toBeUndefined();
      expect(orch.interrupts).toEqual([]);
      expect(client.threads.getState).toHaveBeenCalledTimes(2);
      read(createThreadState({ messages: [message("reply")] }));
      await vi.waitFor(() => expect(orch.messages).toEqual([message("reply")]));
      expect(orch.interrupts).toEqual([]);
      expect(onError).toHaveBeenCalledWith(
        expect.objectContaining({ name: "UnknownInterruptError" }),
        expect.objectContaining({ run_id: "run-1" })
      );
      orch.dispose();
    });

    it("when another tab answered first, an answer queued behind this tab's run shows no error, keeps the interrupt hidden and reads the thread", async () => {
      const ended = deferred();
      mockRunStream(
        [{ event: "values", data: { messages: [], __interrupt__: [{ id: "i1" }] } }],
        { ended: ended.promise }
      );
      (client.runs.create as Mock).mockResolvedValueOnce({
        run_id: "run-2",
        created_at: new Date().toISOString(),
      });
      mockJoinStream([answeredElsewhere("i1")], Promise.resolve());
      const orch = orchestrator();
      orch.initThreadId("t1");
      await orch.hydrationPromise;
      void orch.submit({ messages: [] });
      await vi.waitFor(() => expect(orch.interrupts).toHaveLength(1));
      await orch.respond("ok");
      let read!: (state: unknown) => void;
      (client.threads.getState as Mock).mockReturnValue(
        new Promise((resolve) => {
          read = resolve;
        })
      );

      ended.resolve();
      await vi.waitFor(() =>
        expect(client.runs.joinStream).toHaveBeenCalledWith(
          "t1",
          "run-2",
          expect.anything()
        )
      );
      await vi.waitFor(() => expect(orch.isLoading).toBe(false));

      expect(orch.error).toBeUndefined();
      expect(orch.interrupts).toEqual([]);
      read(createThreadState({ messages: [message("reply")] }));
      await vi.waitFor(() => expect(orch.messages).toEqual([message("reply")]));
      expect(orch.interrupts).toEqual([]);
      orch.dispose();
    });

    it("when another tab answered first, shows the interrupts the answer also named that the read finds still pending", async () => {
      (client.threads.getState as Mock).mockResolvedValue(pendingState("i1", "i2"));
      mockRunStream([answeredElsewhere("i1")], { ended: Promise.resolve() });
      const orch = orchestrator();
      orch.initThreadId("t1");
      await orch.hydrationPromise;
      let read!: (state: unknown) => void;
      (client.threads.getState as Mock).mockReturnValueOnce(
        new Promise((resolve) => {
          read = resolve;
        })
      );

      await orch.respondAll({ i1: "yes", i2: "yes" });
      await vi.waitFor(() => expect(orch.isLoading).toBe(false));
      expect(orch.interrupts).toEqual([]);

      read(pendingState("i2"));
      await vi.waitFor(() =>
        expect(orch.interrupts.map((interrupt) => interrupt.id)).toEqual(["i2"])
      );
      orch.dispose();
    });

    it("when another tab answered first and the read after it hangs, shows the answered interrupts again after 10 s", async () => {
      (client.threads.getState as Mock).mockResolvedValue(pendingState("i1", "i2"));
      mockRunStream([answeredElsewhere("i1")], { ended: Promise.resolve() });
      const orch = orchestrator();
      orch.initThreadId("t1");
      await orch.hydrationPromise;
      (client.threads.getState as Mock).mockReturnValue(new Promise(() => {}));

      vi.useFakeTimers();
      try {
        await orch.respondAll({ i1: "yes", i2: "yes" });
        await vi.advanceTimersByTimeAsync(0);
        expect(orch.isLoading).toBe(false);

        await vi.advanceTimersByTimeAsync(9_999);
        expect(orch.interrupts).toEqual([]);
        await vi.advanceTimersByTimeAsync(1);
        expect(orch.interrupts.map((interrupt) => interrupt.id)).toEqual(["i1", "i2"]);
        orch.dispose();
      } finally {
        vi.useRealTimers();
      }
    });

    it("when another tab answered first and the read after a queued answer hangs, joins the next queued run after 10 s", async () => {
      const ended = deferred();
      mockRunStream(
        [{ event: "values", data: { messages: [], __interrupt__: [{ id: "i1" }] } }],
        { ended: ended.promise }
      );
      (client.runs.create as Mock)
        .mockResolvedValueOnce({ run_id: "run-2", created_at: new Date().toISOString() })
        .mockResolvedValueOnce({ run_id: "run-3", created_at: new Date().toISOString() });
      mockJoinStream([answeredElsewhere("i1")], Promise.resolve());
      const orch = orchestrator();
      orch.initThreadId("t1");
      await orch.hydrationPromise;
      void orch.submit({ messages: [] });
      await vi.waitFor(() => expect(orch.interrupts).toHaveLength(1));
      await orch.respond("ok");
      (client.threads.getState as Mock).mockReturnValue(new Promise(() => {}));
      const joined = (runId: string) =>
        (client.runs.joinStream as Mock).mock.calls.some((call) => call[1] === runId);

      vi.useFakeTimers();
      try {
        ended.resolve();
        await vi.advanceTimersByTimeAsync(0);
        expect(joined("run-2")).toBe(true);
        await orch.submit({ messages: [message("next")] });

        await vi.advanceTimersByTimeAsync(9_999);
        expect(joined("run-3")).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        expect(joined("run-3")).toBe(true);
        orch.dispose();
      } finally {
        vi.useRealTimers();
      }
    });

    it.each([
      { reason: "ambiguous", error: "UnknownInterruptError" },
      { reason: "not_pending", error: "ValueError" },
    ])(
      "still shows $error with reason $reason as the error",
      async ({ reason, error }) => {
        const refusal = answeredElsewhere("i1");
        mockRunStream([{ ...refusal, data: { ...refusal.data, reason, error } }], {
          ended: Promise.resolve(),
        });
        const orch = orchestrator();
        orch.initThreadId("t1");

        await orch.respond("yes", { interruptId: "i1" });
        await vi.waitFor(() => expect(orch.isLoading).toBe(false));

        expect(orch.error).toMatchObject({ name: error });
        orch.dispose();
      }
    );

    it("stop() cancels a run respond() started", async () => {
      mockRunStream();
      const orch = orchestrator();
      orch.initThreadId("t1");

      await orch.respond("yes", { interruptId: "i1" });
      await orch.stop();

      expect(client.runs.cancel).toHaveBeenCalledExactlyOnceWith("t1", "run-1");
      orch.dispose();
    });
  });

  describe("interrupt namespaces", () => {
    it("come from the deepest updates event that raised the interrupt", async () => {
      const raised = { __interrupt__: [{ id: "i1", value: "?" }] };
      mockRunStream([
        { event: "updates|tools:a|tools:b", data: raised },
        { event: "updates|tools:a", data: raised },
        { event: "values", data: { messages: [], ...raised } },
      ]);
      const orch = orchestrator();
      orch.initThreadId("t1");

      void orch.submit({ messages: [] });

      await vi.waitFor(() =>
        expect(orch.interrupts).toEqual([
          expect.objectContaining({ id: "i1", namespace: ["tools:a", "tools:b"] }),
        ])
      );
      await orch.stop();
      orch.dispose();
    });

    it("come from the task's checkpoint for interrupts read from the state", async () => {
      (client.threads.getState as Mock).mockResolvedValue({
        ...createThreadState({ messages: [] }),
        next: ["tools"],
        tasks: [
          {
            id: "task-1",
            name: "tools",
            interrupts: [{ id: "i1", value: "?" }],
            checkpoint: { checkpoint_ns: "tools:abc" },
            state: null,
            error: null,
          },
        ],
      });
      const orch = orchestrator();
      orch.initThreadId("t1");
      await orch.hydrationPromise;

      expect(orch.interrupts).toEqual([
        expect.objectContaining({ id: "i1", namespace: ["tools:abc"] }),
      ]);
      orch.dispose();
    });
  });

  describe("queue: local", () => {
    it("keeps a submit made during a run and sends it once the run ends", async () => {
      const ended = deferred();
      mockRunStream(undefined, { ended: ended.promise });
      const orch = orchestrator({ queue: "local" });
      orch.initThreadId("t1");
      void orch.submit({ messages: [message("first")] });
      await vi.waitFor(() => expect(orch.isLoading).toBe(true));

      await orch.submit({ messages: [message("second")] });
      expect(orch.queueEntries).toEqual([
        expect.objectContaining({ values: { messages: [message("second")] } }),
      ]);
      expect(client.runs.create).not.toHaveBeenCalled();

      ended.resolve();
      await vi.waitFor(() => expect(client.runs.stream).toHaveBeenCalledTimes(2));
      expect(streamInput(1)).toMatchObject({ messages: [message("second")] });
      expect(orch.queueSize).toBe(0);
      orch.dispose();
    });

    it("sends nothing it queued once disposed", async () => {
      mockRunStream();
      const orch = orchestrator({ queue: "local" });
      orch.initThreadId("t1");
      void orch.submit({ messages: [message("first")] });
      await vi.waitFor(() => expect(orch.isLoading).toBe(true));
      await orch.submit({ messages: [message("second")] });

      orch.dispose();
      await vi.waitFor(() => expect(orch.isLoading).toBe(false));
      await flushMicrotasks(10);

      expect(client.runs.stream).toHaveBeenCalledOnce();
    });

    it("cancels and clears entries without a request", async () => {
      mockRunStream();
      const orch = orchestrator({ queue: "local" });
      orch.initThreadId("t1");
      void orch.submit({ messages: [] });
      await vi.waitFor(() => expect(orch.isLoading).toBe(true));
      await orch.submit({ messages: [] });
      await orch.submit({ messages: [] });

      expect(await orch.cancelQueueItem(orch.queueEntries[0].id)).toBe(true);
      await orch.clearQueue();

      expect(orch.queueSize).toBe(0);
      expect(client.runs.cancel).not.toHaveBeenCalled();
      await orch.stop();
      orch.dispose();
    });

    it("sends a submit with reject to the server, which refuses it", async () => {
      mockRunStream();
      const orch = orchestrator({ queue: "local" });
      orch.initThreadId("t1");
      void orch.submit({ messages: [] });
      await vi.waitFor(() => expect(orch.isLoading).toBe(true));

      await orch.submit({ messages: [] }, { multitaskStrategy: "reject" });

      expect(orch.queueSize).toBe(1);
      expect(client.runs.create).toHaveBeenCalledWith(
        "t1",
        "test-assistant",
        expect.objectContaining({ multitaskStrategy: "reject" })
      );
      await orch.stop();
      orch.dispose();
    });
  });

  it("shows a submit's input at once and sends the ids it minted", async () => {
    mockRunStream(undefined, { created: new Promise(() => {}) });
    const orch = orchestrator();
    orch.initThreadId("t1");
    await orch.hydrationPromise;

    void orch.submit({ messages: [{ type: "human", content: "hi" }] } as never);
    await vi.waitFor(() => expect(orch.messages).toHaveLength(1));

    const [shown] = orch.messageInstances;
    expect(shown).toMatchObject({ content: "hi" });
    expect(shown.id).toEqual(expect.any(String));
    expect(streamInput().messages).toEqual([
      expect.objectContaining({ type: "human", content: "hi", id: shown.id }),
    ]);
    orch.dispose();
  });

  it("sends a new thread's run first, on the id onThreadId got, and the run creates the thread", async () => {
    const created = deferred();
    mockRunStream(undefined, {
      created: created.promise,
      ended: Promise.resolve(),
    });
    const onThreadId = vi.fn();
    const orch = orchestrator({ onThreadId });

    const first = orch.submit(
      { messages: [message("a")] },
      { metadata: { from: "chat" } }
    );
    await vi.waitFor(() => expect(client.runs.stream).toHaveBeenCalled());

    expect(client.threads.create).not.toHaveBeenCalled();
    const [threadId, , payload] = (client.runs.stream as Mock).mock.calls[0];
    expect(onThreadId).toHaveBeenCalledExactlyOnceWith(threadId);
    expect(orch.threadId).toBe(threadId);
    expect(payload).toMatchObject({
      ifNotExists: "create",
      metadata: { from: "chat" },
    });
    expect(orch.messages.map(({ id }) => id)).toEqual(["a"]);

    created.resolve();
    await first;
    await orch.submit({ messages: [message("b")] });
    const [nextThreadId, , nextPayload] = (client.runs.stream as Mock).mock
      .calls[1];
    expect(nextThreadId).toBe(threadId);
    expect(nextPayload.ifNotExists).toBeUndefined();
    expect(client.threads.create).not.toHaveBeenCalled();
    orch.dispose();
  });

  it("keeps a new thread's first input, marked failed, when its run fails before creating the thread, and the next run creates it", async () => {
    (client.runs.stream as Mock).mockReturnValueOnce({
      [Symbol.asyncIterator]: () => ({
        next: () => Promise.reject(new Error("HTTP 500")),
      }),
    });
    (client.threads.getState as Mock).mockRejectedValueOnce(
      Object.assign(new Error("HTTP 404"), { status: 404 })
    );
    const orch = orchestrator();

    await orch.submit({ messages: [message("hi")] });

    expect(orch.messages.map(({ id }) => id)).toEqual(["hi"]);
    expect(
      orch.messageMetadataStore.getSnapshot().get("hi")?.optimisticStatus
    ).toBe("failed");
    expect(orch.error).toBeInstanceOf(Error);

    mockRunStream(undefined, { ended: Promise.resolve() });
    await orch.submit({ messages: [message("again")] });
    const [failed, next] = (client.runs.stream as Mock).mock.calls;
    expect(next[0]).toBe(failed[0]);
    expect(next[2].ifNotExists).toBe("create");
    orch.dispose();
  });

  it.each([
    { name: "removes a key", before: {} },
    { name: "puts back a key's value", before: { count: 1 } },
  ])(
    "a run that fails before sending values $name its input set, and keeps its message as failed",
    async ({ before }) => {
      (client.threads.getState as Mock).mockResolvedValue(
        createThreadState({ messages: [], ...before })
      );
      (client.runs.stream as Mock).mockReturnValue({
        [Symbol.asyncIterator]: () => ({
          next: () => Promise.reject(new Error("HTTP 404")),
        }),
      });
      const orch = orchestrator();
      orch.initThreadId("t1");
      await orch.hydrationPromise;

      await orch.submit({ messages: [message("hi")], count: 2 });

      const { messages, ...rest } = orch.values;
      expect(rest).toStrictEqual(before);
      expect(messages.map(({ id }) => id)).toEqual(["hi"]);
      expect(
        orch.messageMetadataStore.getSnapshot().get("hi")?.optimisticStatus
      ).toBe("failed");
      orch.dispose();
    }
  );

  it("a submit made while a new thread's first run fails before creating it creates the thread with its own run", async () => {
    const fail = deferred();
    (client.runs.stream as Mock).mockReturnValueOnce({
      [Symbol.asyncIterator]: () => ({
        next: () =>
          fail.promise.then(() => Promise.reject(new Error("HTTP 500"))),
      }),
    });
    mockJoinStream([], Promise.resolve());
    const orch = orchestrator();
    const first = orch.submit({ messages: [message("a")] });
    await vi.waitFor(() => expect(client.runs.stream).toHaveBeenCalled());
    const threadId = orch.threadId;

    const second = orch.submit({ messages: [message("b")] });
    await flushMicrotasks(10);
    expect(client.runs.create).not.toHaveBeenCalled();
    fail.resolve();
    await first;
    await second;

    expect(client.threads.create).not.toHaveBeenCalled();
    expect(client.runs.create).toHaveBeenCalledExactlyOnceWith(
      threadId,
      "test-assistant",
      expect.objectContaining({ ifNotExists: "create" })
    );
    orch.dispose();
  });

  it("a submit with its own optimisticValues shows only those and sends its input with an id", async () => {
    mockRunStream(undefined, { created: new Promise(() => {}) });
    const orch = orchestrator();
    orch.initThreadId("t1");
    await orch.hydrationPromise;
    const input = { type: "human", content: "hi" };

    void orch.submit({ messages: [input] } as never, {
      optimisticValues: (prev: TestState) => ({
        ...prev,
        messages: [...(prev.messages ?? []), input],
      }),
    } as never);
    await vi.waitFor(() => expect(client.runs.stream).toHaveBeenCalled());

    expect(orch.messages).toHaveLength(1);
    expect(streamInput().messages).toMatchObject([
      { ...input, id: expect.any(String) },
    ]);
    orch.dispose();
  });

  it("with optimistic false, sends the input with an id and shows nothing early", async () => {
    mockRunStream(undefined, { created: new Promise(() => {}) });
    const orch = orchestrator({ optimistic: false });
    orch.initThreadId("t1");
    await orch.hydrationPromise;
    const input = { type: "human", content: "hi" };

    void orch.submit({ messages: [input] } as never);
    await vi.waitFor(() => expect(client.runs.stream).toHaveBeenCalled());

    expect(orch.messages).toHaveLength(0);
    expect(streamInput().messages).toMatchObject([
      { ...input, id: expect.any(String) },
    ]);
    orch.dispose();
  });

  it("a submit with interrupt during a run replaces its stream at once", async () => {
    mockRunStream();
    const orch = orchestrator();
    orch.initThreadId("t1");
    void orch.submit({ messages: [] });
    await vi.waitFor(() => expect(orch.isLoading).toBe(true));

    void orch.submit({ messages: [] }, { multitaskStrategy: "interrupt" });

    await vi.waitFor(() => expect(client.runs.stream).toHaveBeenCalledTimes(2));
    expect(
      (client.runs.stream as Mock).mock.calls[0][2].signal.aborted
    ).toBe(true);
    await orch.stop();
    orch.dispose();
  });

  describe("message metadata", () => {
    const config = (checkpoint_id: string) => ({
      thread_id: "t1",
      checkpoint_ns: "",
      checkpoint_id,
      checkpoint_map: null,
    });
    const step = (id: string, parent: string | null, wrote: string[]) => ({
      checkpoint: config(id),
      parent_checkpoint: parent == null ? null : config(parent),
      tasks: [{ id: `task-${id}`, result: { messages: wrote.map(message) } }],
    });
    type Step = ReturnType<typeof step>;

    function serveHistory(histories: Record<string, Step[]>) {
      (client.threads.getHistory as Mock).mockImplementation(
        async (
          threadId: string,
          options: {
            limit: number;
            before?: { configurable: { checkpoint_id: string } };
          }
        ) => {
          const entries = histories[threadId] ?? [];
          const before = options.before?.configurable.checkpoint_id;
          const from =
            before == null
              ? 0
              : entries.findIndex(
                  (e) => e.checkpoint.checkpoint_id === before
                ) + 1;
          return entries.slice(from, from + options.limit);
        }
      );
    }

    function showState(heads: Record<string, [string, ...string[]]>) {
      (client.threads.getState as Mock).mockImplementation(
        async (threadId: string) => {
          const [checkpoint, ...ids] = heads[threadId];
          return {
            ...createThreadState({ messages: ids.map(message) }),
            checkpoint: config(checkpoint),
          };
        }
      );
    }

    const metadata = (orch: StreamOrchestrator<TestState>, id: string) =>
      orch.messageMetadataStore.getSnapshot().get(id);

    it("places the shown messages' fork points after a load and after each run", async () => {
      const history = [
        step("c2", "c1", []),
        step("c1", "c0", ["a1"]),
        step("c0", null, ["h1"]),
      ];
      serveHistory({ t1: history });
      showState({ t1: ["c2", "h1", "a1"] });
      const orch = orchestrator();
      orch.initThreadId("t1");
      await orch.hydrationPromise;
      const release = orch.trackMessageMetadata();

      await vi.waitFor(() =>
        expect(metadata(orch, "a1")?.parentCheckpointId).toBe("c1")
      );
      expect(metadata(orch, "h1")?.parentCheckpointId).toBe("c0");

      history.unshift(
        step("c5", "c4", []),
        step("c4", "c3", ["a2"]),
        step("c3", "c2", ["h2"])
      );
      showState({ t1: ["c5", "h1", "a1", "h2", "a2"] });
      mockRunStream(
        [
          {
            event: "values",
            data: { messages: ["h1", "a1", "h2", "a2"].map(message) },
          },
        ],
        { ended: Promise.resolve() }
      );
      await orch.submit({ messages: [message("h2")] });

      await vi.waitFor(() =>
        expect(metadata(orch, "a2")?.parentCheckpointId).toBe("c4")
      );
      expect(metadata(orch, "h2")?.parentCheckpointId).toBe("c3");
      expect(client.threads.getHistory).toHaveBeenCalledTimes(2);
      release();
      orch.dispose();
    });

    async function loadedBeforeRunWithoutValues() {
      const history = [
        step("c2", "c1", []),
        step("c1", "c0", ["a1"]),
        step("c0", null, ["h1"]),
      ];
      serveHistory({ t1: history });
      showState({ t1: ["c2", "h1", "a1"] });
      const orch = orchestrator();
      orch.initThreadId("t1");
      await orch.hydrationPromise;
      orch.trackMessageMetadata();
      await vi.waitFor(() =>
        expect(metadata(orch, "a1")?.parentCheckpointId).toBe("c1")
      );

      history.unshift(
        step("c5", "c4", []),
        step("c4", "c3", ["a2"]),
        step("c3", "c2", ["h2"])
      );
      showState({ t1: ["c5", "h1", "a1", "h2", "a2"] });
      const events = [
        {
          event: "messages",
          data: [{ ...message("lc_run--a2"), type: "ai" }, {}],
        },
      ];
      mockRunStream(events, { ended: Promise.resolve() });
      mockJoinStream(events, Promise.resolve());
      return orch;
    }

    const messageReads = () =>
      (client.threads.getHistory as Mock).mock.calls.filter(([, options]) =>
        options.select?.includes("values.messages")
      );

    it.each([
      [
        "submitted",
        (orch: StreamOrchestrator<TestState>) =>
          orch.submit({ messages: [message("h2")] }),
      ],
      [
        "joined",
        (orch: StreamOrchestrator<TestState>) => orch.joinStream("run-1"),
      ],
    ])(
      "places the fork points of a %s run that streamed no values once the read after it lands, from what the server saved",
      async (_, run) => {
        const orch = await loadedBeforeRunWithoutValues();
        await run(orch);

        await vi.waitFor(() =>
          expect(metadata(orch, "h2")?.parentCheckpointId).toBe("c3")
        );
        expect(messageReads()).toEqual([]);
        expect(metadata(orch, "a2")?.parentCheckpointId).toBe("c4");
        orch.dispose();
      }
    );

    it.each([
      ["fails", () => Promise.reject(new Error("read failed"))],
      ["hangs", () => new Promise(() => {})],
    ])(
      "places a run's fork points from what shows when the read after it %s",
      async (_, read) => {
        const orch = await loadedBeforeRunWithoutValues();
        (client.threads.getState as Mock).mockImplementation(read);
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        try {
          await orch.submit({ messages: [message("h2")] });
          await vi.advanceTimersByTimeAsync(10_000);
        } finally {
          vi.useRealTimers();
        }

        await vi.waitFor(() =>
          expect(metadata(orch, "h2")?.parentCheckpointId).toBe("c3")
        );
        orch.dispose();
      }
    );

    it("places the fork points of a thread switched to while the read after a run hangs", async () => {
      const orch = await loadedBeforeRunWithoutValues();
      (client.threads.getState as Mock).mockImplementation(
        () => new Promise(() => {})
      );
      await orch.submit({ messages: [message("h2")] });

      serveHistory({ t2: [step("d0", null, ["x1"])] });
      showState({ t2: ["d0", "x1"] });
      orch.switchThread("t2");

      await vi.waitFor(() =>
        expect(metadata(orch, "x1")?.parentCheckpointId).toBe("d0")
      );
      orch.dispose();
    });

    it("reads back only as far as the messages tracked by id need", async () => {
      const wrote: Record<number, string[]> = {
        0: ["h1"],
        1: ["a1"],
        27: ["h2"],
        28: ["a2"],
      };
      serveHistory({
        t1: Array.from({ length: 30 }, (_, index) => {
          const n = 29 - index;
          return step(`c${n}`, n === 0 ? null : `c${n - 1}`, wrote[n] ?? []);
        }),
      });
      showState({ t1: ["c29", "h1", "a1", "h2", "a2"] });
      const orch = orchestrator();
      orch.initThreadId("t1");
      await orch.hydrationPromise;

      orch.trackMessageMetadata("a2");
      await vi.waitFor(() =>
        expect(metadata(orch, "a2")?.parentCheckpointId).toBe("c28")
      );
      expect(client.threads.getHistory).toHaveBeenCalledTimes(1);
      expect(metadata(orch, "h1")?.parentCheckpointId).toBeUndefined();

      orch.trackMessageMetadata("h1");
      await vi.waitFor(() =>
        expect(metadata(orch, "h1")?.parentCheckpointId).toBe("c0")
      );
      orch.dispose();
    });

    it("reads fork points in one walk for trackers that start together", async () => {
      const wrote: Record<number, string[]> = {
        0: ["h1"],
        1: ["a1"],
        27: ["h2"],
        28: ["a2"],
      };
      serveHistory({
        t1: Array.from({ length: 30 }, (_, index) => {
          const n = 29 - index;
          return step(`c${n}`, n === 0 ? null : `c${n - 1}`, wrote[n] ?? []);
        }),
      });
      showState({ t1: ["c29", "h1", "a1", "h2", "a2"] });
      const orch = orchestrator();
      orch.initThreadId("t1");
      await orch.hydrationPromise;

      orch.trackMessageMetadata("a2");
      orch.trackMessageMetadata("a1");
      await vi.waitFor(() =>
        expect(metadata(orch, "a1")?.parentCheckpointId).toBe("c1")
      );
      expect(metadata(orch, "a2")?.parentCheckpointId).toBe("c28");
      expect(client.threads.getHistory).toHaveBeenCalledTimes(2);
      orch.dispose();
    });

    it("places the fork points of a branch shown with setBranch while another is newer", async () => {
      const state = (
        id: string,
        parent: string | null,
        wrote: string[],
        holds: string[]
      ) => ({
        ...step(id, parent, wrote),
        values: { messages: holds.map(message) },
        next: [],
        metadata: undefined,
        created_at: null,
      });
      const history = [
        state("c4", "c3", [], ["h1", "b"]),
        state("c3", "c0", ["b"], ["h1"]),
        state("c2", "c1", [], ["h1", "a"]),
        state("c1", "c0", ["a"], ["h1"]),
        state("c0", null, ["h1"], []),
      ];
      (client.threads.getHistory as Mock).mockImplementation(
        async (
          _threadId: string,
          options: {
            limit: number;
            select?: string[];
            before?: { configurable: { checkpoint_id: string } };
          }
        ) => {
          const before = options.before?.configurable.checkpoint_id;
          const from =
            before == null
              ? 0
              : history.findIndex((e) => e.checkpoint.checkpoint_id === before) +
                1;
          return history
            .slice(from, from + options.limit)
            .map(({ values, ...rest }) =>
              options.select == null ? { values, ...rest } : rest
            );
        }
      );
      const orch = orchestrator({ fetchStateHistory: true });
      orch.initThreadId("t1");
      await orch.hydrationPromise;
      orch.setBranch("c1");
      expect(orch.messages.map(({ id }) => id)).toEqual(["h1", "a"]);

      orch.trackMessageMetadata();

      await vi.waitFor(() =>
        expect(metadata(orch, "a")?.parentCheckpointId).toBe("c1")
      );
      expect(metadata(orch, "h1")?.parentCheckpointId).toBe("c0");
      orch.dispose();
    });

    it("reads no history while nothing tracks metadata, or when nothing is new", async () => {
      serveHistory({
        t1: [step("c1", "c0", ["a1"]), step("c0", null, ["h1"])],
      });
      showState({ t1: ["c1", "h1", "a1"] });
      const orch = orchestrator();
      orch.initThreadId("t1");
      await orch.hydrationPromise;
      await flushMicrotasks();
      expect(client.threads.getHistory).not.toHaveBeenCalled();

      orch.trackMessageMetadata();
      await vi.waitFor(() =>
        expect(metadata(orch, "a1")?.parentCheckpointId).toBe("c1")
      );
      orch.trackMessageMetadata()();
      await orch.hydrate();
      await flushMicrotasks();

      expect(client.threads.getHistory).toHaveBeenCalledOnce();
      orch.dispose();
    });

    it("drops the read of a thread it leaves and reads the new thread at once", async () => {
      let finishFirstRead!: () => void;
      (client.threads.getHistory as Mock).mockImplementation(
        (threadId: string) =>
          threadId === "t1"
            ? new Promise((resolve) => {
                finishFirstRead = () => resolve([step("c0", null, ["m1"])]);
              })
            : Promise.resolve([step("c9", null, ["m2"])])
      );
      showState({ t1: ["c0", "m1"], t2: ["c9", "m2"] });
      const orch = orchestrator();
      orch.initThreadId("t1");
      await orch.hydrationPromise;
      orch.trackMessageMetadata();
      await vi.waitFor(() =>
        expect(client.threads.getHistory).toHaveBeenCalled()
      );

      orch.switchThread("t2");

      await vi.waitFor(() =>
        expect(metadata(orch, "m2")?.parentCheckpointId).toBe("c9")
      );
      expect(
        (client.threads.getHistory as Mock).mock.calls[0][1].signal.aborted
      ).toBe(true);
      finishFirstRead();
      await flushMicrotasks();
      expect(metadata(orch, "m1")).toBeUndefined();
      orch.dispose();
    });

    it("reads older pages until it finds a message's first write", async () => {
      const history = Array.from({ length: 12 }, (_, index) => {
        const n = 11 - index;
        return step(
          `c${n}`,
          n === 0 ? null : `c${n - 1}`,
          n === 0 ? ["h1"] : []
        );
      });
      serveHistory({ t1: history });
      showState({ t1: ["c11", "h1"] });
      const orch = orchestrator();
      orch.initThreadId("t1");
      await orch.hydrationPromise;
      orch.trackMessageMetadata();

      await vi.waitFor(() =>
        expect(metadata(orch, "h1")?.parentCheckpointId).toBe("c0")
      );
      expect(client.threads.getHistory).toHaveBeenLastCalledWith(
        "t1",
        expect.objectContaining({
          before: { configurable: { checkpoint_id: "c2" } },
        })
      );
      orch.dispose();
    });

    it("sends messages the client can't read as they are", async () => {
      mockRunStream(undefined, { created: new Promise(() => {}) });
      const orch = orchestrator({ optimistic: false });
      orch.initThreadId("t1");
      const input = { messages: [{ type: "custom", content: "hi" }] };

      void orch.submit(input as never);
      await vi.waitFor(() => expect(client.runs.stream).toHaveBeenCalled());

      expect(streamInput()).toEqual(input);
      orch.dispose();
    });

    it("sends a submit queued on the server with an id on each message", async () => {
      mockRunStream();
      const orch = orchestrator();
      orch.initThreadId("t1");
      void orch.submit({ messages: [] });
      await vi.waitFor(() => expect(orch.isLoading).toBe(true));

      await orch.submit({
        messages: [{ type: "human", content: "next" }],
      } as never);

      expect(
        (client.runs.create as Mock).mock.calls[0][2].input.messages
      ).toEqual([
        expect.objectContaining({ content: "next", id: expect.any(String) }),
      ]);
      await orch.stop();
      orch.dispose();
    });

    it("an optimistic message is pending until a values event of its run holds it", async () => {
      const ended = deferred();
      mockRunStream(
        [{ event: "values", data: { messages: [message("h1")] } }],
        { ended: ended.promise }
      );
      const orch = orchestrator();
      orch.initThreadId("t1");
      await orch.hydrationPromise;

      const sent = orch.submit({ messages: [message("h1")] });
      expect(metadata(orch, "h1")?.optimisticStatus).toBe("pending");

      await vi.waitFor(() =>
        expect(metadata(orch, "h1")?.optimisticStatus).toBe("sent")
      );
      expect(orch.isLoading).toBe(true);
      ended.resolve();
      await sent;
      orch.dispose();
    });

    it("an optimistic message is failed when its run fails before that, until a reload that shows it saved", async () => {
      serveHistory({ t1: [step("c0", null, ["h1"])] });
      mockRunStream(
        [{ event: "error", data: { error: "ValueError", message: "boom" } }],
        { ended: Promise.resolve() }
      );
      const orch = orchestrator();
      orch.initThreadId("t1");
      await orch.hydrationPromise;
      orch.trackMessageMetadata();

      await orch.submit({ messages: [message("h1")] });
      await vi.waitFor(() =>
        expect(metadata(orch, "h1")).toEqual({
          parentCheckpointId: "c0",
          optimisticStatus: "failed",
        })
      );

      showState({ t1: ["c0", "h1"] });
      await orch.hydrate();

      await vi.waitFor(() =>
        expect(metadata(orch, "h1")).toEqual({ parentCheckpointId: "c0" })
      );
      orch.dispose();
    });
  });

  describe("activate()", () => {
    const nextTask = () => new Promise<void>((resolve) => queueTask(resolve));

    it("survives StrictMode's remount, and the last release disposes", async () => {
      const orch = orchestrator();
      const listener = vi.fn();
      orch.subscribe(listener);

      orch.activate()();
      const release = orch.activate();
      await nextTask();
      orch.setBranch("a");
      expect(listener).toHaveBeenCalledOnce();

      release();
      await nextTask();
      orch.setBranch("b");
      expect(listener).toHaveBeenCalledOnce();
    });

    it("disposes on release even when other code clears every pending timer", async () => {
      const orch = orchestrator();
      const listener = vi.fn();
      orch.subscribe(listener);

      const release = orch.activate();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      release();
      vi.clearAllTimers();
      vi.useRealTimers();
      await nextTask();
      orch.setBranch("a");
      expect(listener).not.toHaveBeenCalled();
    });
  });

  describe("lifecycle and tool events", () => {
    function withInfo(info: () => Promise<unknown>) {
      const read = vi.fn(info);
      (client as unknown as { info: Mock }).info = read;
      return read;
    }
    const lifecycleServer = () =>
      withInfo(() => Promise.resolve({ flags: { stream_lifecycle: true } }));
    const sentModes = (call = 0) =>
      (client.runs.stream as Mock).mock.calls[call][2].streamMode;
    const taskCall = {
      id: "call_1",
      name: "task",
      args: { subagent_type: "researcher", description: "Research" },
    };
    const started = {
      event: "lifecycle|tools:a",
      data: { event: "started", namespace: ["tools:a"], tool_call_id: "call_1" },
    };
    const withTask = {
      event: "updates",
      data: {
        model: {
          messages: [{ id: "ai-1", type: "ai", content: "", tool_calls: [taskCall] }],
        },
      },
    };

    it("two engines on one client read /info once", async () => {
      const read = lifecycleServer();
      orchestrator({ filterSubagentMessages: true }).dispose();
      orchestrator({ onToolEvent: vi.fn() }).dispose();
      await flushMicrotasks();

      expect(read).toHaveBeenCalledOnce();
    });

    it("clients built with one config read /info once, and a client with other headers reads its own", async () => {
      const read = vi
        .spyOn(Client.prototype, "info")
        .mockResolvedValue({ flags: { stream_lifecycle: true } });
      onTestFinished(() => read.mockRestore());
      const config = { apiUrl: "http://one-server.test", apiKey: null };
      for (const each of [
        new Client(config),
        new Client(config),
        new Client({ ...config, defaultHeaders: { "x-tenant": "other" } }),
      ]) {
        orchestrator({ onToolEvent: vi.fn() }, each).dispose();
      }
      await flushMicrotasks();

      expect(read).toHaveBeenCalledTimes(2);
    });

    it("a client reads /info again when another client's read of that server failed", async () => {
      const read = vi
        .spyOn(Client.prototype, "info")
        .mockRejectedValueOnce(
          Object.assign(new Error("unavailable"), { status: 503 })
        )
        .mockResolvedValue({ flags: { stream_lifecycle: true } });
      onTestFinished(() => read.mockRestore());
      const config = { apiUrl: "http://flaky-server.test", apiKey: null };
      for (const each of [new Client(config), new Client(config), new Client(config)]) {
        orchestrator({ onToolEvent: vi.fn() }, each).dispose();
        await flushMicrotasks();
      }

      expect(read).toHaveBeenCalledTimes(2);
    });

    it("clients of one server read /info again once the shared read is 5 minutes old", async () => {
      const read = vi
        .spyOn(Client.prototype, "info")
        .mockResolvedValue({ flags: { stream_lifecycle: true } });
      const start = Date.now();
      const now = vi.spyOn(Date, "now").mockReturnValue(start);
      onTestFinished(() => {
        read.mockRestore();
        now.mockRestore();
      });
      const config = { apiUrl: "http://aging-server.test", apiKey: null };
      for (const age of [0, 5 * 60_000 - 1, 5 * 60_000]) {
        now.mockReturnValue(start + age);
        orchestrator({ onToolEvent: vi.fn() }, new Client(config)).dispose();
        await flushMicrotasks();
      }

      expect(read).toHaveBeenCalledTimes(2);
    });

    it.each([
      { flags: { stream_lifecycle: true }, sent: true },
      { flags: {}, sent: false },
    ])("asks for lifecycle and tools when the server's flags are $flags: $sent", async ({ flags, sent }) => {
      withInfo(() => Promise.resolve({ flags }));
      mockRunStream(undefined, { ended: Promise.resolve() });
      const orch = orchestrator({
        filterSubagentMessages: true,
        onToolEvent: vi.fn(),
      });
      orch.initThreadId("t1");

      await orch.submit({ messages: [] });

      expect(sentModes().includes("lifecycle")).toBe(sent);
      expect(sentModes().includes("tools")).toBe(sent);
      orch.dispose();
    });

    it("a failed /info read leaves lifecycle and tools out", async () => {
      withInfo(() => Promise.reject(new Error("no route")));
      mockRunStream(undefined, { ended: Promise.resolve() });
      const orch = orchestrator({ filterSubagentMessages: true });
      orch.initThreadId("t1");

      await orch.submit({ messages: [] });

      expect(sentModes()).toEqual(["values", "updates"]);
      orch.dispose();
    });

    it.each([
      { status: undefined, again: true },
      { status: 503, again: true },
      { status: 404, again: false },
    ])("a failed /info read with status $status is read again by the next run: $again", async ({ status, again }) => {
      const read = withInfo(() => Promise.reject(Object.assign(new Error("failed"), { status })));
      mockRunStream(undefined, { ended: Promise.resolve() });
      const orch = orchestrator();
      orch.trackStreamMode("lifecycle");
      orch.initThreadId("t1");

      await orch.submit({ messages: [] });
      read.mockResolvedValue({ flags: { stream_lifecycle: true } });
      await orch.submit({ messages: [] });

      expect(read).toHaveBeenCalledTimes(again ? 2 : 1);
      expect(sentModes(1).includes("lifecycle")).toBe(again);
      orch.dispose();
    });

    it("a submit's own streamMode goes as it is", async () => {
      withInfo(() => Promise.resolve({ flags: {} }));
      mockRunStream(undefined, { ended: Promise.resolve() });
      const orch = orchestrator();
      orch.initThreadId("t1");

      await orch.submit({ messages: [] }, { streamMode: ["tools"] });

      expect(sentModes()).toContain("tools");
      orch.dispose();
    });

    it("a 422 for lifecycle is retried once without lifecycle and tools", async () => {
      lifecycleServer();
      (client.runs.stream as Mock).mockImplementation(
        (_threadId: string, _assistantId: string, payload: RunsStreamPayload) => ({
          async *[Symbol.asyncIterator]() {
            if ((payload as unknown as { streamMode: string[] }).streamMode.includes("lifecycle")) {
              throw Object.assign(new Error("Unprocessable"), { status: 422 });
            }
            payload.onRunCreated?.({ run_id: "run-1" });
            yield { event: "values", data: { messages: [message("m1")] } };
          },
        })
      );
      const onError = vi.fn();
      const orch = orchestrator({
        filterSubagentMessages: true,
        onToolEvent: vi.fn(),
        onError,
      });
      orch.initThreadId("t1");

      await orch.submit({ messages: [] });

      expect(client.runs.stream).toHaveBeenCalledTimes(2);
      expect(sentModes(0)).toEqual(expect.arrayContaining(["lifecycle", "tools"]));
      expect(sentModes(1)).toEqual(["values", "updates"]);
      expect(onError).not.toHaveBeenCalled();
      orch.dispose();
    });

    it("a queued run refused with a 422 is created again without lifecycle", async () => {
      lifecycleServer();
      const end = deferred();
      mockRunStream(undefined, { ended: end.promise });
      (client.runs.create as Mock)
        .mockRejectedValueOnce(Object.assign(new Error("Unprocessable"), { status: 422 }))
        .mockResolvedValueOnce({ run_id: "run-2", created_at: new Date().toISOString() });
      const orch = orchestrator({ filterSubagentMessages: true });
      orch.initThreadId("t1");
      const first = orch.submit({ messages: [] });
      await vi.waitFor(() => expect(orch.isLoading).toBe(true));

      await orch.submit({ messages: [] });

      const modes = (client.runs.create as Mock).mock.calls.map((call) => call[2].streamMode);
      expect(modes).toEqual([
        expect.arrayContaining(["lifecycle"]),
        ["values", "updates"],
      ]);
      expect(orch.queueEntries.map((entry) => entry.id)).toEqual(["run-2"]);
      end.resolve();
      await first;
      orch.dispose();
    });

    it.each(["not_pending", "ambiguous"])(
      "an answer refused as %s leaves the subagents still open running",
      async (reason) => {
        lifecycleServer();
        mockRunStream([withTask, started], { ended: Promise.resolve() });
        const orch = orchestrator({ filterSubagentMessages: true });
        orch.initThreadId("t1");
        await orch.submit({ messages: [] });
        await vi.waitFor(() => expect(orch.isLoading).toBe(false));
        expect(orch.getSubagent("call_1")?.status).toBe("running");

        const refusal = answeredElsewhere("i1");
        mockRunStream([{ ...refusal, data: { ...refusal.data, reason } }], {
          ended: Promise.resolve(),
        });
        await orch.respond("yes", { interruptId: "i1" });
        await vi.waitFor(() => expect(orch.isLoading).toBe(false));
        await flushMicrotasks();

        expect(orch.getSubagent("call_1")?.status).toBe("running");
        orch.dispose();
      }
    );

    it("a run cancelled mid-subagent closes it with an error", async () => {
      lifecycleServer();
      mockRunStream(
        [withTask, started, { event: "error", data: { error: "UserInterrupt", message: "" } }],
        { ended: Promise.resolve() }
      );
      const orch = orchestrator({ filterSubagentMessages: true });
      orch.initThreadId("t1");

      await orch.submit({ messages: [] });

      await vi.waitFor(() =>
        expect(orch.getSubagent("call_1")?.status).toBe("error")
      );
      orch.dispose();
    });

    it.each([
      { name: "a stop that doesn't cancel", stop: { cancel: false } },
      { name: "a dropped connection", drop: true },
    ])("$name leaves the run's subagents running", async ({ stop, drop }) => {
      lifecycleServer();
      (client.runs.stream as Mock).mockImplementation(
        (_threadId: string, _assistantId: string, payload: RunsStreamPayload) => ({
          async *[Symbol.asyncIterator]() {
            payload.onRunCreated?.({ run_id: "run-1" });
            yield withTask;
            yield started;
            if (drop) throw new TypeError("network error");
            await openUntil(payload.signal);
          },
        })
      );
      const orch = orchestrator({ filterSubagentMessages: true });
      orch.initThreadId("t1");

      const run = orch.submit({ messages: [] });
      await vi.waitFor(() =>
        expect(orch.getSubagent("call_1")?.status).toBe("running")
      );
      if (stop) await orch.stop(stop);
      await run;
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(orch.getSubagent("call_1")?.status).toBe("running");
      expect(client.runs.cancel).not.toHaveBeenCalled();
      orch.dispose();
    });

    it("stop() that cancels the run closes its subagents", async () => {
      lifecycleServer();
      mockRunStream([withTask, started]);
      const orch = orchestrator({ filterSubagentMessages: true });
      orch.initThreadId("t1");

      void orch.submit({ messages: [] });
      await vi.waitFor(() =>
        expect(orch.getSubagent("call_1")?.status).toBe("running")
      );
      await orch.stop();

      expect(orch.getSubagent("call_1")?.status).toBe("error");
      expect(client.runs.cancel).toHaveBeenCalledWith("t1", "run-1");
      orch.dispose();
    });

    it("a paused run leaves its subagent running", async () => {
      lifecycleServer();
      mockRunStream(
        [
          withTask,
          started,
          { event: "updates", data: { __interrupt__: [] } },
          { event: "end", data: { status: "success" } },
        ],
        { ended: Promise.resolve() }
      );
      const onRunEnd = vi.fn();
      const orch = orchestrator({ filterSubagentMessages: true, onRunEnd });
      orch.initThreadId("t1");

      await orch.submit({ messages: [] });

      await vi.waitFor(() => expect(onRunEnd).toHaveBeenCalled());
      expect(orch.getSubagent("call_1")?.status).toBe("running");
      orch.dispose();
    });

    it("hands each event to channel listeners in the 1.x shape", async () => {
      mockRunStream(
        [
          { event: "custom", data: { kind: "stats" } },
          { event: "custom|tools:a", data: 2 },
          { event: "end", data: { status: "success" } },
        ],
        { ended: Promise.resolve() }
      );
      const orch = orchestrator();
      orch.initThreadId("t1");
      const events: unknown[] = [];
      orch.onChannelEvent((event) => events.push(event));

      await orch.submit({ messages: [] });

      expect(events).toEqual([
        {
          method: "custom",
          params: { namespace: [], timestamp: expect.any(Number), data: { payload: { kind: "stats" } } },
        },
        {
          method: "custom",
          params: { namespace: ["tools:a"], timestamp: expect.any(Number), data: { payload: 2 } },
        },
        {
          method: "lifecycle",
          params: { namespace: [], timestamp: expect.any(Number), data: { event: "completed" } },
        },
      ]);
      orch.dispose();
    });

    it("a throwing channel listener doesn't end the stream", async () => {
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      mockRunStream(
        [
          { event: "custom", data: 1 },
          { event: "values", data: { messages: [message("m1")] } },
        ],
        { ended: Promise.resolve() }
      );
      const onError = vi.fn();
      const orch = orchestrator({ onError });
      orch.initThreadId("t1");
      orch.onChannelEvent(() => {
        throw new Error("listener bug");
      });

      await orch.submit({ messages: [] });

      expect(onError).not.toHaveBeenCalled();
      expect(orch.error).toBeUndefined();
      orch.dispose();
    });
  });

  describe("scoped subagents", () => {
    const flags = { stream_lifecycle: true, stream_namespaces: true };
    function withFlags(serverFlags: Record<string, boolean> | undefined) {
      const read = vi.fn(() =>
        serverFlags == null
          ? Promise.reject(new Error("no route"))
          : Promise.resolve({ flags: serverFlags })
      );
      (client as unknown as { info: Mock }).info = read;
      return read;
    }
    const streamed = (call = 0) =>
      (client.runs.stream as Mock).mock.calls[call][2];
    const joined = (call = 0) =>
      (client.runs.joinStream as Mock).mock.calls[call][2];

    it("a run it creates streams subgraphs, and on a filtering server only the main conversation", async () => {
      withFlags(flags);
      mockRunStream(undefined, { ended: Promise.resolve() });
      const orch = orchestrator({ scopedSubagents: true });
      orch.initThreadId("t1");

      await orch.submit({ messages: [] });

      expect(streamed()).toMatchObject({
        streamSubgraphs: true,
        streamNamespaces: [""],
      });
      expect(streamed().streamMode).toContain("lifecycle");
      orch.dispose();
    });

    it.each([
      { name: "scopedSubagents off", options: {}, serverFlags: flags },
      {
        name: "a server without stream_namespaces",
        options: { scopedSubagents: true },
        serverFlags: { stream_lifecycle: true },
      },
      {
        name: "a submit with streamSubgraphs false",
        options: { scopedSubagents: true },
        serverFlags: flags,
        submit: { streamSubgraphs: false },
      },
    ])("with $name the run's stream asks for no namespace", async ({ options, serverFlags, submit }) => {
      withFlags(serverFlags);
      mockRunStream(undefined, { ended: Promise.resolve() });
      const orch = orchestrator(options);
      orch.initThreadId("t1");

      await orch.submit({ messages: [] }, submit);

      expect(streamed().streamNamespaces).toBeUndefined();
      orch.dispose();
    });

    it("the 422 retry drops the namespace filter too", async () => {
      withFlags(flags);
      (client.runs.stream as Mock).mockImplementation(
        (_threadId: string, _assistantId: string, payload: RunsStreamPayload) => ({
          async *[Symbol.asyncIterator]() {
            if ((payload as unknown as { streamMode: string[] }).streamMode.includes("lifecycle")) {
              throw Object.assign(new Error("Unprocessable"), { status: 422 });
            }
            payload.onRunCreated?.({ run_id: "run-1" });
            yield { event: "values", data: { messages: [] } };
          },
        })
      );
      const orch = orchestrator({ scopedSubagents: true });
      orch.initThreadId("t1");

      await orch.submit({ messages: [] });

      expect(streamed(0).streamNamespaces).toEqual([""]);
      expect(streamed(1).streamNamespaces).toBeUndefined();
      orch.dispose();
    });

    it.each([
      { stream_mode: ["values", "lifecycle"], subgraphs: true, namespaces: [""] },
      { stream_mode: ["values"], subgraphs: true, namespaces: undefined },
      { stream_mode: ["values", "lifecycle"], subgraphs: false, namespaces: undefined },
    ])(
      "a joined run with stream_mode $stream_mode and subgraphs $subgraphs streams namespaces $namespaces",
      async ({ stream_mode, subgraphs, namespaces }) => {
        withFlags(flags);
        listRuns([{ run_id: "run-9", kwargs: { stream_mode, subgraphs } }]);
        mockJoinStream([], Promise.resolve());
        const orch = orchestrator({ scopedSubagents: true });

        orch.initThreadId("t1");
        await orch.hydrationPromise;
        await vi.waitFor(() => expect(client.runs.joinStream).toHaveBeenCalled());

        expect(joined().streamNamespaces).toEqual(namespaces);
        expect(client.runs.get).not.toHaveBeenCalled();
        orch.dispose();
      }
    );

    it.each([
      { server: "a filtering server", serverFlags: flags, kwargs: { stream_mode: ["values"] }, values: true },
      { server: "a filtering server", serverFlags: flags, kwargs: { stream_mode: ["updates"] }, values: false },
      { server: "a server that can't filter", serverFlags: { stream_lifecycle: true }, kwargs: { stream_mode: ["updates"] }, values: false },
      { server: "a server that can't filter", serverFlags: { stream_lifecycle: true }, kwargs: { stream_mode: ["values"] }, values: true },
      { server: "a filtering server", serverFlags: flags, kwargs: undefined, values: false },
    ])(
      "a joined run on $server with options $kwargs tells its panels values: $values",
      async ({ serverFlags, kwargs, values }) => {
        withFlags(serverFlags);
        listRuns([{ run_id: "run-9", ...(kwargs && { kwargs }) }]);
        mockJoinStream([], Promise.resolve());
        const orch = orchestrator({ scopedSubagents: true });
        const setRun = vi.spyOn(orch.scopes, "setRun");

        orch.initThreadId("t1");
        await orch.hydrationPromise;

        await vi.waitFor(() =>
          expect(setRun).toHaveBeenCalledWith("run-9", expect.objectContaining({ values }))
        );
        expect(client.runs.get).not.toHaveBeenCalled();
        orch.dispose();
      }
    );

    it("keeps subagent tokens out of the main conversation on a server that can't filter", async () => {
      withFlags({ stream_lifecycle: true });
      mockRunStream(
        [
          { event: "values", data: { messages: [message("m1")] } },
          {
            event: "messages|tools:a",
            data: [{ id: "sub", type: "ai", content: "subagent" }, {}],
          },
        ],
        { ended: Promise.resolve() }
      );
      const orch = orchestrator({ scopedSubagents: true });
      orch.initThreadId("t1");

      await orch.submit({ messages: [] });

      expect(streamed().streamNamespaces).toBeUndefined();
      expect(orch.messages.map((m) => m.id)).toEqual(["m1"]);
      orch.dispose();
    });

    it("a run queued on the server streams subgraphs too", async () => {
      withFlags(flags);
      const end = deferred();
      mockRunStream(undefined, { ended: end.promise });
      const orch = orchestrator({ scopedSubagents: true });
      orch.initThreadId("t1");
      const first = orch.submit({ messages: [] });
      await vi.waitFor(() => expect(orch.isLoading).toBe(true));

      await orch.submit({ messages: [] });

      expect((client.runs.create as Mock).mock.calls[0][2]).toMatchObject({
        streamSubgraphs: true,
      });
      end.resolve();
      await first;
      orch.dispose();
    });

    it("a run the app joins is read once for its options", async () => {
      withFlags(flags);
      (client.runs.get as Mock).mockResolvedValue({
        status: "running",
        kwargs: { stream_mode: ["lifecycle"], subgraphs: true },
      });
      mockJoinStream([], Promise.resolve());
      const orch = orchestrator({ scopedSubagents: true, durableRuns: false });
      orch.initThreadId("t1");

      await orch.joinStream("run-7");

      expect(client.runs.get).toHaveBeenCalledWith("t1", "run-7", {
        signal: expect.any(AbortSignal),
      });
      expect(joined().streamNamespaces).toEqual([""]);
      orch.dispose();
    });

    it("a held scope joins the engine's own run, filtered to its namespace", async () => {
      withFlags(flags);
      const end = deferred();
      mockRunStream(undefined, { ended: end.promise });
      mockJoinStream([
        {
          event: "messages|tools:a",
          data: [{ id: "a1", type: "ai", content: "from a" }, {}],
        },
      ]);
      const orch = orchestrator({ scopedSubagents: true });
      orch.initThreadId("t1");
      const scope = orch.scopes.acquire(["tools:a"]);

      const run = orch.submit({ messages: [] });
      await vi.waitFor(() =>
        expect(scope.getSnapshot().messages.map((m) => m.id)).toEqual(["a1"])
      );

      expect(joined()).toMatchObject({
        lastEventId: "-1",
        streamNamespaces: ["tools:a"],
      });
      end.resolve();
      await run;
      scope.release();
      orch.dispose();
    });

    it("stop() ends the panels' join, also when the run goes on", async () => {
      withFlags(flags);
      mockRunStream();
      mockJoinStream();
      const orch = orchestrator({ scopedSubagents: true });
      orch.initThreadId("t1");
      const scope = orch.scopes.acquire(["tools:a"]);
      void orch.submit({ messages: [] });
      await vi.waitFor(() => expect(client.runs.joinStream).toHaveBeenCalled());

      await orch.stop({ cancel: false });

      expect(joined().signal.aborted).toBe(true);
      scope.release();
      orch.dispose();
    });

    it("a run joined from its loaded head lists the subagents the head started, and a panel joins its namespace", async () => {
      withFlags(flags);
      const [ask, delegate] = createSubagentStateValues().messages;
      (client.threads.getState as Mock).mockResolvedValue(
        createThreadState({ messages: [ask, delegate] })
      );
      listRuns([{ run_id: "run-9", kwargs: { stream_mode: ["lifecycle"], subgraphs: true } }]);
      mockJoinStream([
        {
          event: "lifecycle|tools:ns-1",
          data: { event: "started", tool_call_id: "task-1", namespace: ["tools:ns-1"] },
        },
      ]);
      const orch = orchestrator({ scopedSubagents: true });
      orch.initThreadId("t1");

      await vi.waitFor(() =>
        expect(orch.getSubagent("task-1")).toMatchObject({
          status: "running",
          namespace: ["tools:ns-1"],
        })
      );
      const scope = orch.scopes.acquire((await orch.resolveSubagentNamespace("task-1"))!);

      await vi.waitFor(() =>
        expect(client.runs.joinStream).toHaveBeenCalledWith(
          "t1",
          "run-9",
          expect.objectContaining({ streamNamespaces: ["tools:ns-1"] })
        )
      );
      scope.release();
      orch.dispose();
    });

    it("leaves a reloaded subagent's history to its scope", async () => {
      withFlags(flags);
      const state = createThreadState(createSubagentStateValues());
      (client.threads.getHistory as Mock).mockResolvedValue([state]);
      const orch = orchestrator({
        scopedSubagents: true,
        fetchStateHistory: true,
      });
      orch.initThreadId("t1");
      await orch.hydrationPromise;

      expect(orch.reconstructSubagentsIfNeeded()).toBeNull();

      expect(orch.getSubagent("task-1")?.status).toBe("complete");
      expect(client.threads.getHistory).toHaveBeenCalledOnce();
      orch.dispose();
    });

    it("warns once per client, once a subagent's scope is held, when the server can't filter subagents", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      withFlags({});
      const first = orchestrator({ scopedSubagents: true });
      const second = orchestrator({ scopedSubagents: true });
      await flushMicrotasks(10);
      expect(warn).not.toHaveBeenCalled();

      first.scopes.acquire(["tools:a"]).release();
      second.scopes.acquire(["tools:b"]).release();
      await vi.waitFor(() => expect(warn).toHaveBeenCalled());

      expect(warn).toHaveBeenCalledOnce();
      first.dispose();
      second.dispose();
    });

    it("reads the server's /info only once activated", async () => {
      withFlags(flags);
      const orch = new StreamOrchestrator<TestState>(
        createOptions({ scopedSubagents: true }),
        createAccessors(client)
      );
      orch.initThreadId("t1");
      await orch.hydrationPromise;
      expect((client as unknown as { info: Mock }).info).not.toHaveBeenCalled();

      orch.activate();
      await vi.waitFor(() =>
        expect((client as unknown as { info: Mock }).info).toHaveBeenCalledOnce()
      );
      orch.dispose();
    });

    it("a subgraph's panel shows the messages it shares with the main conversation, and a subagent's leaves them out before its namespace is known", async () => {
      withFlags(flags);
      (client.threads.getState as Mock).mockResolvedValue(
        createThreadState(createSubagentStateValues())
      );
      (client.threads.getHistory as Mock).mockImplementation(
        async (_threadId: string, { checkpoint }: { checkpoint: { checkpoint_ns: string } }) => [
          createThreadState({
            messages: [
              { id: "m1", content: "research tires", type: "human" },
              { id: `${checkpoint.checkpoint_ns} reply`, content: "", type: "ai" },
            ],
          }),
        ]
      );
      const orch = orchestrator({ filterSubagentMessages: true, scopedSubagents: true });
      orch.initThreadId("t1");
      await orch.hydrationPromise;
      orch.reconstructSubagentsIfNeeded();
      expect(orch.getSubagent("task-1")?.namespace).toEqual([]);

      const subgraph = orch.scopes.acquire(["child:1"]);
      const subagent = orch.scopes.acquire(["tools:sub"]);
      const ids = (scope: typeof subgraph) =>
        scope.getSnapshot().messages.map((m) => m.id);

      await vi.waitFor(() => expect(ids(subgraph)).toEqual(["m1", "child:1 reply"]));
      await vi.waitFor(() => expect(ids(subagent)).toEqual(["tools:sub reply"]));
      subgraph.release();
      subagent.release();
      orch.dispose();
    });

    it("takes a reloaded subagent's namespace from its task tool message at load", async () => {
      withFlags(flags);
      const values = createSubagentStateValues();
      values.messages[2].artifact = { checkpoint_ns: "tools:stamped" };
      (client.threads.getState as Mock).mockResolvedValue(createThreadState(values));
      const orch = orchestrator({ filterSubagentMessages: true, scopedSubagents: true });
      orch.initThreadId("t1");
      await orch.hydrationPromise;
      orch.reconstructSubagentsIfNeeded();

      expect(orch.getSubagent("task-1")).toMatchObject({
        namespace: ["tools:stamped"],
        parentId: null,
        depth: 1,
      });
      await expect(orch.resolveSubagentNamespace("task-1")).resolves.toEqual([
        "tools:stamped",
      ]);
      expect(client.threads.getHistory).not.toHaveBeenCalled();
      orch.dispose();
    });

    it("gives a reloaded subagent depth 1 before its namespace is known", async () => {
      withFlags(flags);
      (client.threads.getState as Mock).mockResolvedValue(
        createThreadState(createSubagentStateValues())
      );
      const orch = orchestrator({ filterSubagentMessages: true, scopedSubagents: true });
      orch.initThreadId("t1");
      await orch.hydrationPromise;
      orch.reconstructSubagentsIfNeeded();

      expect(orch.getSubagent("task-1")).toMatchObject({ namespace: [], depth: 1 });
      orch.dispose();
    });

    it("finds a paused subagent's namespace in the newest two history entries", async () => {
      withFlags(flags);
      const values = createSubagentStateValues();
      const [, aiMessage] = values.messages;
      values.messages.pop();
      (client.threads.getState as Mock).mockResolvedValue(
        createThreadState(values)
      );
      (client.threads.getHistory as Mock).mockResolvedValue([
        {
          tasks: [
            {
              id: "pregel-1",
              name: "tools",
              path: ["__pregel_push", 0],
              interrupts: [],
            },
          ],
        },
        {
          tasks: [
            {
              id: "model-1",
              name: "model",
              path: ["__pregel_pull", "model"],
              result: { messages: [aiMessage] },
            },
          ],
        },
      ]);
      const orch = orchestrator({
        filterSubagentMessages: true,
        scopedSubagents: true,
      });
      orch.initThreadId("t1");
      await orch.hydrationPromise;
      orch.reconstructSubagentsIfNeeded();

      await expect(orch.resolveSubagentNamespace("task-1")).resolves.toEqual([
        "tools:pregel-1",
      ]);
      expect(client.threads.getHistory).toHaveBeenCalledOnce();
      expect(client.threads.getHistory).toHaveBeenCalledWith("t1", expect.objectContaining({ limit: 2 }));
      expect(orch.getSubagent("task-1")?.namespace).toEqual(["tools:pregel-1"]);
      orch.dispose();
    });

    it("finds a finished subagent's namespace without the stamp in a deeper page of the history", async () => {
      withFlags(flags);
      const values = createSubagentStateValues();
      const toolMessage = values.messages[2];
      (client.threads.getState as Mock).mockResolvedValue(createThreadState(values));
      (client.threads.getHistory as Mock).mockResolvedValue([
        {
          tasks: [
            {
              id: "pregel-1",
              name: "tools",
              path: ["__pregel_push", 0],
              result: { messages: [toolMessage] },
            },
          ],
        },
      ]);
      const orch = orchestrator({ filterSubagentMessages: true, scopedSubagents: true });
      orch.initThreadId("t1");
      await orch.hydrationPromise;
      orch.reconstructSubagentsIfNeeded();

      await expect(orch.resolveSubagentNamespace("task-1")).resolves.toEqual(["tools:pregel-1"]);
      expect(client.threads.getHistory).toHaveBeenCalledWith("t1", expect.objectContaining({ limit: 20 }));
      orch.dispose();
    });

    it("shows a reloaded subagent's own messages when its task is 45 checkpoints back and its tool message has no stamp", async () => {
      withFlags(flags);
      const values = createSubagentStateValues();
      const toolMessage = values.messages[2];
      (client.threads.getState as Mock).mockResolvedValue(createThreadState(values));
      const history = Array.from({ length: 60 }, (_, i) => ({
        checkpoint: { checkpoint_id: `cp-${i}` },
        tasks:
          i === 45
            ? [
                {
                  id: "pregel-1",
                  name: "tools",
                  path: ["__pregel_push", 0, false],
                  result: { messages: [toolMessage] },
                },
              ]
            : [],
      }));
      (client.threads.getHistory as Mock).mockImplementation(
        async (
          _threadId: string,
          options: {
            limit: number;
            before?: { configurable: { checkpoint_id: string } };
            checkpoint?: { checkpoint_ns: string };
          }
        ) => {
          if (options.checkpoint?.checkpoint_ns === "tools:pregel-1") {
            return [
              createThreadState({
                messages: [{ id: "s1", content: "sized the tires", type: "ai" }],
              }),
            ];
          }
          const start =
            history.findIndex(
              ({ checkpoint }) => checkpoint.checkpoint_id === options.before?.configurable.checkpoint_id
            ) + 1;
          return history.slice(start, start + options.limit);
        }
      );
      const orch = orchestrator({ filterSubagentMessages: true, scopedSubagents: true });
      orch.initThreadId("t1");
      await orch.hydrationPromise;
      orch.reconstructSubagentsIfNeeded();

      const namespace = await orch.resolveSubagentNamespace("task-1");
      expect(namespace).toEqual(["tools:pregel-1"]);
      const scope = orch.scopes.acquire(namespace!);

      await vi.waitFor(() =>
        expect(scope.getSnapshot().messages.map((m) => m.content)).toEqual(["sized the tires"])
      );
      scope.release();
      orch.dispose();
    });

    describe("a lookup of a subagent its run hasn't started yet", () => {
      const withTask = {
        event: "updates",
        data: {
          model: {
            messages: [
              {
                id: "ai-1",
                type: "ai",
                content: "",
                tool_calls: [
                  {
                    id: "call_1",
                    name: "task",
                    args: { subagent_type: "researcher", description: "Research" },
                  },
                ],
              },
            ],
          },
        },
      };

      it.each(["after", "during"])(
        "gets the namespace the run starts it at, %s its history read",
        async (when) => {
          withFlags(flags);
          const start = deferred();
          (client.runs.stream as Mock).mockImplementation(
            (_threadId: string, _assistantId: string, payload: RunsStreamPayload) => ({
              async *[Symbol.asyncIterator]() {
                payload.onRunCreated?.({ run_id: "run-1" });
                yield withTask;
                await start.promise;
                yield {
                  event: "lifecycle|tools:a",
                  data: { event: "started", namespace: ["tools:a"], tool_call_id: "call_1" },
                };
                await openUntil(payload.signal);
              },
            })
          );
          let answer!: (history: unknown[]) => void;
          (client.threads.getHistory as Mock).mockReturnValue(
            new Promise((resolve) => {
              answer = resolve;
            })
          );
          const orch = orchestrator({ scopedSubagents: true });
          orch.initThreadId("t1");
          void orch.submit({ messages: [] });
          await vi.waitFor(() => expect(orch.getSubagent("call_1")?.status).toBe("pending"));

          const lookup = orch.resolveSubagentNamespace("call_1");
          await vi.waitFor(() =>
            expect(client.threads.getHistory).toHaveBeenCalledWith("t1", expect.objectContaining({ limit: 2 }))
          );
          if (when === "after") {
            answer([]);
            await flushMicrotasks();
          }
          start.resolve();
          await vi.waitFor(() => expect(orch.getSubagent("call_1")?.namespace).toEqual(["tools:a"]));
          answer([]);

          await expect(lookup).resolves.toEqual(["tools:a"]);
          orch.dispose();
        }
      );

      it("finds nothing once the run ends without starting it", async () => {
        withFlags(flags);
        const end = deferred();
        mockRunStream([withTask], { ended: end.promise });
        const orch = orchestrator({ scopedSubagents: true });
        orch.initThreadId("t1");
        const run = orch.submit({ messages: [] });
        await vi.waitFor(() => expect(orch.getSubagent("call_1")?.status).toBe("pending"));

        const lookup = orch.resolveSubagentNamespace("call_1");
        end.resolve();
        await run;

        await expect(lookup).resolves.toBeUndefined();
        orch.dispose();
      });

      it("finds nothing, and reads nothing more, once the engine is disposed while it waits", async () => {
        withFlags(flags);
        mockRunStream([withTask]);
        const orch = orchestrator({ scopedSubagents: true });
        orch.initThreadId("t1");
        void orch.submit({ messages: [] });
        await vi.waitFor(() => expect(orch.getSubagent("call_1")?.status).toBe("pending"));
        const lookup = orch.resolveSubagentNamespace("call_1");
        await vi.waitFor(() => expect(client.threads.getHistory).toHaveBeenCalled());
        await new Promise((resolve) => setTimeout(resolve, 0));

        orch.dispose();

        await expect(lookup).resolves.toBeUndefined();
        expect(client.threads.getHistory).toHaveBeenCalledOnce();
      });
    });

    describe("lookups asked at the same time", () => {
      async function reloadedSubagent() {
        withFlags(flags);
        const values = createSubagentStateValues();
        (client.threads.getState as Mock).mockResolvedValue(
          createThreadState(values)
        );
        const orch = orchestrator({
          filterSubagentMessages: true,
          scopedSubagents: true,
        });
        orch.initThreadId("t1");
        await orch.hydrationPromise;
        orch.reconstructSubagentsIfNeeded();
        return { orch, toolMessage: values.messages[2] };
      }

      it("read the history once for one subagent", async () => {
        const { orch, toolMessage } = await reloadedSubagent();
        (client.threads.getHistory as Mock).mockResolvedValue([
          {
            tasks: [
              {
                id: "pregel-1",
                name: "tools",
                path: ["__pregel_push", 0],
                result: { messages: [toolMessage] },
              },
            ],
          },
        ]);

        const found = await Promise.all([
          orch.resolveSubagentNamespace("task-1"),
          orch.resolveSubagentNamespace("task-1"),
        ]);

        expect(found).toEqual([["tools:pregel-1"], ["tools:pregel-1"]]);
        expect(client.threads.getHistory).toHaveBeenCalledOnce();
        orch.dispose();
      });

      it("aren't shared across a thread switch", async () => {
        const { orch } = await reloadedSubagent();
        (client.threads.getHistory as Mock).mockReturnValue(
          new Promise(() => {})
        );
        const before = orch.resolveSubagentNamespace("task-1");

        await orch.hydrate("t2");

        expect(orch.resolveSubagentNamespace("task-1")).not.toBe(before);
        expect(client.threads.getHistory).toHaveBeenLastCalledWith(
          "t2",
          expect.anything()
        );
        orch.dispose();
      });
    });
  });

  describe("watchThread", () => {
    type ThreadEvent = { id?: string; event: string; data: unknown };
    type ThreadConnection = {
      threadId: string;
      lastEventId?: string;
      signal: AbortSignal;
      closed: boolean;
      send(...events: ThreadEvent[]): void;
      fail(error: unknown): void;
    };

    let connections: ThreadConnection[];

    function mockThreadStream() {
      connections = [];
      (client.threads as unknown as Record<string, unknown>).joinStream = vi.fn(
        (
          threadId: string,
          options: { lastEventId?: string; signal: AbortSignal }
        ) => {
          const queue: ThreadEvent[] = [];
          let failure: unknown;
          let wake = () => {};
          const connection: ThreadConnection = {
            threadId,
            lastEventId: options.lastEventId,
            signal: options.signal,
            closed: false,
            send: (...events) => {
              queue.push(...events);
              wake();
            },
            fail: (error) => {
              failure = error;
              wake();
            },
          };
          connections.push(connection);
          return (async function* () {
            try {
              for (;;) {
                if (options.signal.aborted) {
                  throw Object.assign(new Error("aborted"), {
                    name: "AbortError",
                  });
                }
                const next = queue.shift();
                if (next != null) {
                  yield next;
                  continue;
                }
                if (failure != null) throw failure;
                await new Promise<void>((resolve) => {
                  wake = resolve;
                  options.signal.addEventListener("abort", () => resolve());
                });
              }
            } finally {
              connection.closed = true;
            }
          })();
        }
      );
    }

    const open = () => {
      const connection = connections.at(-1);
      return connection != null &&
        !connection.closed &&
        !connection.signal.aborted
        ? connection
        : undefined;
    };

    const started = (runId: string, id?: string): ThreadEvent => ({
      id,
      event: "metadata",
      data: { run_id: runId, attempt: 1 },
    });

    const done = (runId: string, id?: string): ThreadEvent => ({
      id,
      event: "metadata",
      data: { status: "run_done", run_id: runId },
    });

    const httpError = (status: number) =>
      Object.assign(new Error(`HTTP ${status}`), { status });

    async function watching(
      options?: Partial<StreamOrchestratorOptions<TestState>>
    ) {
      const orch = orchestrator(options);
      orch.initThreadId("t1");
      orch.activate();
      await orch.hydrationPromise;
      await vi.waitFor(() => expect(open()).toBeDefined());
      return orch;
    }

    beforeEach(() => {
      mockThreadStream();
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("joins a run started in another tab and shows it live", async () => {
      (client.runs.get as Mock).mockResolvedValue({ status: "running" });
      mockJoinStream([
        { event: "values", data: { messages: [message("from-b")] } },
      ]);
      const orch = await watching();

      open()!.send(started("run-b", "1-0"));

      await vi.waitFor(() =>
        expect(orch.messages).toEqual([message("from-b")])
      );
      expect(client.runs.joinStream).toHaveBeenCalledWith(
        "t1",
        "run-b",
        expect.objectContaining({ lastEventId: "-1", checkpointId: "cp1" })
      );
      expect(orch.isLoading).toBe(true);
      expect(open()).toBeUndefined();
      orch.dispose();
    });

    it("shows the input of a run started elsewhere until the read after it", async () => {
      (client.runs.get as Mock).mockResolvedValue({
        run_id: "run-b",
        status: "running",
        kwargs: {
          input: { messages: [{ role: "user", content: "from slack" }] },
        },
      });
      const ended = deferred();
      mockJoinStream(
        [
          {
            event: "messages",
            data: [{ id: "a1", type: "ai", content: "On it" }, {}],
          },
        ],
        ended.promise
      );
      const orch = await watching();

      open()!.send(started("run-b", "1-0"));

      await vi.waitFor(() =>
        expect(
          orch.messageInstances.map((m) => [m.getType(), m.content])
        ).toEqual([
          ["human", "from slack"],
          ["ai", "On it"],
        ])
      );
      (client.threads.getState as Mock).mockResolvedValue(
        createThreadState({
          messages: [
            { id: "h1", type: "human", content: "from slack" },
            { id: "a1", type: "ai", content: "On it" },
          ],
        })
      );
      ended.resolve();

      await vi.waitFor(() =>
        expect(orch.messages.map(({ id }) => id)).toEqual(["h1", "a1"])
      );
      orch.dispose();
    });

    it("shows a joined run's values in place of its input", async () => {
      (client.runs.get as Mock).mockResolvedValue({
        run_id: "run-b",
        status: "running",
        kwargs: {
          input: { messages: [{ role: "user", content: "from slack" }] },
        },
      });
      mockJoinStream([
        {
          event: "values",
          data: {
            messages: [{ id: "h1", type: "human", content: "from slack" }],
          },
        },
      ]);
      const orch = await watching();

      open()!.send(started("run-b", "1-0"));

      await vi.waitFor(() =>
        expect(orch.messages.map(({ id }) => id)).toEqual(["h1"])
      );
      orch.dispose();
    });

    it.each([
      {
        name: "fails",
        error: "ValueError",
        head: [{ id: "h1", type: "human", content: "from slack" }],
      },
      { name: "is rolled back", error: "UserRollback", head: [] },
    ])(
      "shows the head in place of the input of a joined run that $name",
      async ({ error, head }) => {
        (client.runs.get as Mock).mockResolvedValue({
          run_id: "run-b",
          status: "running",
          kwargs: {
            input: { messages: [{ role: "user", content: "from slack" }] },
          },
        });
        const failed = deferred();
        (client.runs.joinStream as Mock).mockImplementation(
          async function* () {
            await failed.promise;
            yield { event: "error", data: { error, message: error } };
          }
        );
        const orch = await watching();

        open()!.send(started("run-b", "1-0"));
        await vi.waitFor(() =>
          expect(orch.messageInstances.map((m) => m.content)).toEqual([
            "from slack",
          ])
        );
        (client.threads.getState as Mock).mockResolvedValue(
          createThreadState({ messages: head })
        );
        failed.resolve();

        await vi.waitFor(() =>
          expect(orch.messages.map(({ id }) => id)).toEqual(
            head.map(({ id }) => id)
          )
        );
        orch.dispose();
      }
    );

    it.each([
      {
        name: "keeps a failed run's input",
        error: "ValueError",
        head: [{ id: "h1", type: "human", content: "in-run-b" }],
        shown: ["in-run-b", "in-run-c"],
      },
      {
        name: "drops a rolled back run's input",
        error: "UserRollback",
        head: [],
        shown: ["in-run-c"],
      },
      {
        name: "drops the input of a run rolled back with no event",
        error: undefined,
        head: [],
        shown: ["in-run-c"],
      },
    ])("$name under the next joined run's", async ({ error, head, shown }) => {
      (client.runs.get as Mock).mockImplementation(
        async (_threadId: string, runId: string) => ({
          run_id: runId,
          status: "running",
          kwargs: {
            input: { messages: [{ role: "user", content: `in-${runId}` }] },
          },
        })
      );
      const ended = deferred();
      (client.runs.joinStream as Mock).mockImplementation(async function* (
        _threadId: string,
        runId: string,
        payload: RunsStreamPayload
      ) {
        if (runId === "run-b") {
          await ended.promise;
          if (error != null) {
            yield { event: "error", data: { error, message: error } };
          }
          return;
        }
        await openUntil(payload.signal);
      });
      const headRead = deferred();
      const orch = await watching();
      open()!.send(started("run-b", "1-0"));
      await vi.waitFor(() =>
        expect(orch.messageInstances.map((m) => m.content)).toEqual([
          "in-run-b",
        ])
      );
      (client.threads.getState as Mock).mockImplementation(async () => {
        await headRead.promise;
        return createThreadState({ messages: head });
      });

      ended.resolve();
      await vi.waitFor(() => expect(orch.isLoading).toBe(false));
      open()!.send(started("run-c", "2-0"));
      await vi.waitFor(() =>
        expect(client.runs.get).toHaveBeenCalledWith("t1", "run-c")
      );
      await flushMicrotasks(20);
      headRead.resolve();

      await vi.waitFor(() =>
        expect(orch.messageInstances.map((m) => m.content)).toEqual(shown)
      );
      orch.dispose();
    });

    it("doesn't show a joined run's input after a thread switch while it waits for the read after the run before", async () => {
      (client.runs.get as Mock).mockImplementation(
        async (_threadId: string, runId: string) => ({
          run_id: runId,
          status: "running",
          kwargs: {
            input: { messages: [{ role: "user", content: `in-${runId}` }] },
          },
        })
      );
      const ended = deferred();
      (client.runs.joinStream as Mock).mockImplementation(async function* (
        _threadId: string,
        runId: string,
        payload: RunsStreamPayload
      ) {
        yield { event: "metadata", data: { run_id: runId, attempt: 1 } };
        if (runId === "run-b") {
          await ended.promise;
          return;
        }
        await openUntil(payload.signal);
      });
      const headRead = deferred();
      const orch = await watching();
      open()!.send(started("run-b", "1-0"));
      await vi.waitFor(() =>
        expect(orch.messageInstances.map((m) => m.content)).toEqual([
          "in-run-b",
        ])
      );
      (client.threads.getState as Mock).mockImplementation(async () => {
        await headRead.promise;
        return createThreadState({ messages: [] });
      });
      ended.resolve();
      await vi.waitFor(() => expect(orch.isLoading).toBe(false));
      open()!.send(started("run-c", "2-0"));
      await vi.waitFor(() =>
        expect(client.runs.get).toHaveBeenCalledWith("t1", "run-c")
      );
      await flushMicrotasks(20);

      orch.switchThread("t2");
      headRead.resolve();
      await flushMicrotasks(20);

      expect(orch.messageInstances.map((m) => m.content)).not.toContain(
        "in-run-c"
      );
      orch.dispose();
    });

    it("shows the head in place of the values of a joined run that is rolled back", async () => {
      (client.runs.get as Mock).mockResolvedValue({ status: "running" });
      const ended = deferred();
      (client.runs.joinStream as Mock).mockImplementation(async function* () {
        yield { event: "values", data: { messages: [message("in-run-b")] } };
        await ended.promise;
        yield {
          event: "error",
          data: { error: "UserRollback", message: "rolled back" },
        };
      });
      const orch = await watching();
      open()!.send(started("run-b", "1-0"));
      await vi.waitFor(() =>
        expect(orch.messages).toEqual([message("in-run-b")])
      );
      (client.threads.getState as Mock).mockResolvedValue(
        createThreadState({ messages: [] })
      );

      ended.resolve();

      await vi.waitFor(() => expect(orch.messages).toEqual([]));
      orch.dispose();
    });

    it("keeps the run before a rolled back joined run while the read after it lands", async () => {
      (client.runs.get as Mock).mockResolvedValue({ status: "running" });
      const ended = deferred();
      (client.runs.joinStream as Mock).mockImplementation(async function* (
        _threadId: string,
        runId: string
      ) {
        if (runId === "run-a") {
          yield { event: "values", data: { messages: [message("a1")] } };
          return;
        }
        yield {
          event: "values",
          data: { messages: [message("a1"), message("b1")] },
        };
        await ended.promise;
        yield {
          event: "error",
          data: { error: "UserRollback", message: "rolled back" },
        };
      });
      const orch = await watching();
      open()!.send(started("run-a", "1-0"));
      await vi.waitFor(() =>
        expect(orch.messages.map(({ id }) => id)).toEqual(["a1"])
      );
      await vi.waitFor(() => expect(orch.isLoading).toBe(false));
      await vi.waitFor(() => expect(open()).toBeDefined());
      open()!.send(started("run-b", "2-0"));
      await vi.waitFor(() =>
        expect(orch.messages.map(({ id }) => id)).toEqual(["a1", "b1"])
      );
      (client.threads.getState as Mock).mockImplementation(
        () => new Promise(() => {})
      );

      ended.resolve();
      await vi.waitFor(() => expect(orch.isLoading).toBe(false));

      expect(orch.messages.map(({ id }) => id)).toEqual(["a1"]);
      orch.dispose();
    });

    it("doesn't show the input of a joined run 1.x started", async () => {
      (client.runs.get as Mock).mockResolvedValue({
        run_id: "run-b",
        status: "running",
        kwargs: {
          __protocol_stream_run: true,
          input: { messages: [{ role: "user", content: "from 1.x" }] },
        },
      });
      (client.runs.joinStream as Mock).mockImplementation(async function* (
        _threadId: string,
        runId: string,
        payload: RunsStreamPayload
      ) {
        yield { event: "metadata", data: { run_id: runId, attempt: 1 } };
        await openUntil(payload.signal);
      });
      const orch = await watching();

      open()!.send(started("run-b", "1-0"));
      await vi.waitFor(() => expect(client.runs.joinStream).toHaveBeenCalled());
      await flushMicrotasks(20);

      expect(orch.isLoading).toBe(true);
      expect(orch.messages).toEqual([]);
      orch.dispose();
    });

    it("doesn't show again the input of a joined run whose message is shown", async () => {
      (client.threads.getState as Mock).mockResolvedValue(
        createThreadState({
          messages: [{ id: "h1", type: "human", content: "from slack" }],
        })
      );
      (client.runs.get as Mock).mockResolvedValue({
        run_id: "run-b",
        status: "running",
        kwargs: {
          input: {
            messages: [{ id: "h1", role: "user", content: "from slack" }],
          },
        },
      });
      mockJoinStream(
        [
          {
            event: "messages",
            data: [{ id: "a1", type: "ai", content: "On it" }, {}],
          },
        ],
        new Promise(() => {})
      );
      const orch = await watching();

      open()!.send(started("run-b", "1-0"));

      await vi.waitFor(() =>
        expect(orch.messages.map(({ id }) => id)).toEqual(["h1", "a1"])
      );
      orch.dispose();
    });

    it("pauses while this tab's own run streams, then resumes from its last event and joins a run started meanwhile", async () => {
      const ended = deferred();
      mockRunStream(undefined, { ended: ended.promise });
      (client.runs.get as Mock).mockResolvedValue({ status: "running" });
      const orch = await watching();
      open()!.send(done("run-old", "1-0"));
      await vi.waitFor(() =>
        expect(client.threads.getState).toHaveBeenCalledTimes(2)
      );

      void orch.submit({ messages: [] });
      await vi.waitFor(() => expect(open()).toBeUndefined());
      mockJoinStream();
      ended.resolve();

      await vi.waitFor(() => expect(open()).toBeDefined());
      expect(open()!.lastEventId).toBe("1-0");
      open()!.send(started("run-1", "2-0"), started("run-c", "3-0"));

      await vi.waitFor(() =>
        expect(client.runs.joinStream).toHaveBeenCalledWith(
          "t1",
          "run-c",
          expect.anything()
        )
      );
      expect(client.runs.joinStream).toHaveBeenCalledOnce();
      orch.dispose();
    });

    it("resumes from its last event after the tab was hidden, and reads the state once and joins nothing for a run that started and ended meanwhile", async () => {
      const page = Object.assign(new EventTarget(), {
        visibilityState: "visible",
      });
      vi.stubGlobal("document", page);
      (client.runs.get as Mock).mockResolvedValue({ status: "success" });
      const orch = await watching();
      open()!.send(done("run-old", "1-0"));
      await vi.waitFor(() =>
        expect(client.threads.getState).toHaveBeenCalledTimes(2)
      );

      page.visibilityState = "hidden";
      page.dispatchEvent(new Event("visibilitychange"));
      expect(open()).toBeUndefined();
      page.visibilityState = "visible";
      page.dispatchEvent(new Event("visibilitychange"));
      expect(open()!.lastEventId).toBe("1-0");
      open()!.send(started("run-d", "2-0"), done("run-d", "3-0"));

      await vi.waitFor(() =>
        expect(client.threads.getState).toHaveBeenCalledTimes(3)
      );
      await flushMicrotasks(10);
      expect(client.runs.joinStream).not.toHaveBeenCalled();
      expect(client.threads.getState).toHaveBeenCalledTimes(3);
      orch.dispose();
    });

    it("reads the state once and shows a run that ran while the tab was hidden when it has no last event to resume from", async () => {
      const page = Object.assign(new EventTarget(), {
        visibilityState: "visible",
      });
      vi.stubGlobal("document", page);
      const orch = await watching();
      const reads = (client.threads.getState as Mock).mock.calls.length;

      page.visibilityState = "hidden";
      page.dispatchEvent(new Event("visibilitychange"));
      (client.threads.getState as Mock).mockResolvedValue(
        createThreadState({ messages: [message("from-b")] })
      );
      page.visibilityState = "visible";
      page.dispatchEvent(new Event("visibilitychange"));

      expect(open()!.lastEventId).toBeUndefined();
      await vi.waitFor(() =>
        expect(orch.messages).toEqual([message("from-b")])
      );
      await flushMicrotasks(10);
      expect(client.threads.getState).toHaveBeenCalledTimes(reads + 1);
      orch.dispose();
    });

    it("reads nothing more when it opens again after this tab's own run with no last event", async () => {
      mockRunStream(undefined, { ended: Promise.resolve() });
      const orch = await watching();
      const reads = (client.threads.getState as Mock).mock.calls.length;

      await orch.submit({ messages: [] });
      await vi.waitFor(() => expect(open()).toBeDefined());
      await flushMicrotasks(10);

      expect(open()!.lastEventId).toBeUndefined();
      expect(client.threads.getState).toHaveBeenCalledTimes(reads);
      orch.dispose();
    });

    it("opens again when this tab's run ends, before the read after a run that streamed no values lands, and reads nothing more", async () => {
      const ended = deferred();
      mockRunStream([], { ended: ended.promise });
      const orch = await watching();
      void orch.submit({ messages: [] });
      await vi.waitFor(() => expect(open()).toBeUndefined());
      const reads = (client.threads.getState as Mock).mock.calls.length;
      const read = deferred();
      (client.threads.getState as Mock).mockReturnValueOnce(
        read.promise.then(() => createThreadState({ messages: [] }))
      );

      ended.resolve();
      await vi.waitFor(() => expect(open()).toBeDefined());
      expect(client.threads.getState).toHaveBeenCalledTimes(reads + 1);
      read.resolve();
      await flushMicrotasks(10);

      expect(client.threads.getState).toHaveBeenCalledTimes(reads + 1);
      expect(open()).toBeDefined();
      orch.dispose();
    });

    it("reads the state again when a run it never saw start ends", async () => {
      (client.runs.get as Mock).mockReturnValue(new Promise(() => {}));
      const orch = await watching();
      const reads = (client.threads.getState as Mock).mock.calls.length;

      open()!.send(started("run-x", "1-0"), done("run-x", "2-0"));
      open()!.send(done("run-y", "3-0"));

      await vi.waitFor(() =>
        expect(client.threads.getState).toHaveBeenCalledTimes(reads + 2)
      );
      orch.dispose();
    });

    it("reads the state at the end of a run whose lookup failed, not before", async () => {
      (client.runs.get as Mock).mockRejectedValue(new Error("offline"));
      const orch = await watching();
      const reads = (client.threads.getState as Mock).mock.calls.length;

      open()!.send(started("run-x", "1-0"));
      await vi.waitFor(() => expect(client.runs.get).toHaveBeenCalled());
      await flushMicrotasks(10);
      expect(client.threads.getState).toHaveBeenCalledTimes(reads);

      open()!.send(done("run-x", "2-0"));
      await vi.waitFor(() =>
        expect(client.threads.getState).toHaveBeenCalledTimes(reads + 1)
      );
      expect(client.runs.joinStream).not.toHaveBeenCalled();
      orch.dispose();
    });

    it("reads the state and looks for a running run after a gap", async () => {
      const orch = await watching();
      const reads = (client.threads.getState as Mock).mock.calls.length;
      const lists = (client.runs.list as Mock).mock.calls.length;

      open()!.send({ event: "gap", data: null });

      await vi.waitFor(() =>
        expect(client.runs.list).toHaveBeenCalledTimes(lists + 2)
      );
      expect(client.threads.getState).toHaveBeenCalledTimes(reads + 1);
      orch.dispose();
    });

    it("keeps hiding a loaded breakpoint when a gap's read fails before the load's lookup answers", async () => {
      (client.threads.getState as Mock).mockResolvedValue({
        ...createThreadState({ messages: [] }),
        next: ["agent"],
      });
      const lookup = deferred();
      lookupUntil(lookup.promise);
      const orch = orchestrator();
      orch.initThreadId("t1");
      orch.activate();
      await vi.waitFor(() => expect(open()).toBeDefined());
      (client.threads.getState as Mock).mockRejectedValueOnce(
        new Error("offline")
      );

      open()!.send({ event: "gap", data: null });
      await vi.waitFor(() =>
        expect(client.threads.getState).toHaveBeenCalledTimes(2)
      );
      await flushMicrotasks(20);
      expect(orch.interrupts).toEqual([]);

      lookup.resolve();
      await orch.hydrationPromise;
      expect(orch.interrupts).toEqual([{ when: "breakpoint" }]);
      orch.dispose();
    });

    it("shows no breakpoint from a gap's read while it looks for a running run", async () => {
      const orch = await watching();
      const lookup = deferred();
      lookupUntil(lookup.promise);
      (client.threads.getState as Mock).mockResolvedValueOnce({
        ...createThreadState({ messages: [] }),
        checkpoint: {
          thread_id: "t1",
          checkpoint_id: "cp2",
          checkpoint_ns: "",
          checkpoint_map: null,
        },
        next: ["agent"],
      });

      open()!.send({ event: "gap", data: null });
      await vi.waitFor(() => expect(client.runs.list).toHaveBeenCalled());

      expect(orch.interrupts).toEqual([]);
      lookup.resolve();
      await orch.hydrationPromise;
      orch.dispose();
    });

    it("joins a run started elsewhere without reading it again for its stream mode", async () => {
      (client as unknown as { info: Mock }).info = vi.fn().mockResolvedValue({
        flags: { stream_namespaces: true, stream_lifecycle: true },
      });
      (client.runs.get as Mock).mockResolvedValue({
        status: "running",
        kwargs: { stream_mode: ["values", "lifecycle"], subgraphs: true },
      });
      mockJoinStream();
      const orch = await watching({ scopedSubagents: true });

      open()!.send(started("run-b", "1-0"));

      await vi.waitFor(() =>
        expect(client.runs.joinStream).toHaveBeenCalledWith(
          "t1",
          "run-b",
          expect.objectContaining({ streamNamespaces: [""] })
        )
      );
      expect(client.runs.get).toHaveBeenCalledOnce();
      orch.dispose();
    });

    it("still joins a run whose lookup was in flight when the tab hid", async () => {
      const page = Object.assign(new EventTarget(), {
        visibilityState: "visible",
      });
      vi.stubGlobal("document", page);
      let found!: (run: unknown) => void;
      (client.runs.get as Mock).mockReturnValue(
        new Promise((resolve) => {
          found = resolve;
        })
      );
      mockJoinStream();
      const orch = await watching();

      open()!.send(started("run-e", "1-0"));
      await vi.waitFor(() => expect(client.runs.get).toHaveBeenCalled());
      page.visibilityState = "hidden";
      page.dispatchEvent(new Event("visibilitychange"));
      found({ status: "running" });

      await vi.waitFor(() =>
        expect(client.runs.joinStream).toHaveBeenCalledWith(
          "t1",
          "run-e",
          expect.anything()
        )
      );
      orch.dispose();
    });

    it("hides an interrupt answered in another tab before the answering run's first values, and shows it again when that run ends", async () => {
      (client.threads.getState as Mock).mockResolvedValue({
        ...createThreadState({ messages: [] }),
        next: ["review"],
        tasks: [
          {
            id: "task-1",
            name: "review",
            interrupts: [{ id: "int-1", value: "approve?" }],
          },
        ],
      });
      (client.runs.get as Mock).mockReturnValue(new Promise(() => {}));
      const orch = await watching();
      expect(orch.interrupts.map((i) => i.id)).toEqual(["int-1"]);

      open()!.send(started("run-f", "1-0"), {
        id: "2-0",
        event: "interrupts",
        data: { run_id: "run-f", answered: ["int-1"] },
      });
      await vi.waitFor(() => expect(orch.interrupts).toEqual([]));

      open()!.send(done("run-f", "3-0"));
      await vi.waitFor(() =>
        expect(orch.interrupts.map((i) => i.id)).toEqual(["int-1"])
      );
      orch.dispose();
    });

    const awaitingApproval = {
      ...createThreadState({ messages: [] }),
      next: ["review"],
      tasks: [
        {
          id: "task-1",
          name: "review",
          interrupts: [{ id: "int-1", value: "approve?" }],
        },
      ],
    };

    it.each(["end event", "run lookup"])(
      "keeps an interrupt answered in another tab hidden while the thread is read after the answering run, which the %s reports ended",
      async (reportedBy) => {
        (client.threads.getState as Mock).mockResolvedValue(awaitingApproval);
        let lookedUp!: (run: unknown) => void;
        (client.runs.get as Mock).mockReturnValue(
          new Promise((resolve) => {
            lookedUp = resolve;
          })
        );
        const orch = await watching();
        open()!.send(started("run-f", "1-0"), {
          id: "2-0",
          event: "interrupts",
          data: { run_id: "run-f", answered: ["int-1"] },
        });
        await vi.waitFor(() => expect(orch.interrupts).toEqual([]));

        const reads = (client.threads.getState as Mock).mock.calls.length;
        let readAfterRun!: (state: unknown) => void;
        (client.threads.getState as Mock).mockReturnValue(
          new Promise((resolve) => {
            readAfterRun = resolve;
          })
        );
        if (reportedBy === "end event") open()!.send(done("run-f", "3-0"));
        else lookedUp({ status: "success" });
        await vi.waitFor(() =>
          expect(client.threads.getState).toHaveBeenCalledTimes(reads + 1)
        );
        await flushMicrotasks();
        expect(orch.interrupts).toEqual([]);

        readAfterRun(createThreadState({ messages: [message("approved")] }));
        await vi.waitFor(() =>
          expect(orch.messages).toEqual([message("approved")])
        );
        expect(orch.interrupts).toEqual([]);
        orch.dispose();
      }
    );

    it("shows an interrupt answered in another tab again after 10 s when the read after the answering run hangs", async () => {
      (client.threads.getState as Mock).mockResolvedValue(awaitingApproval);
      (client.runs.get as Mock).mockReturnValue(new Promise(() => {}));
      const orch = await watching();
      open()!.send(started("run-f", "1-0"), {
        id: "2-0",
        event: "interrupts",
        data: { run_id: "run-f", answered: ["int-1"] },
      });
      await vi.waitFor(() => expect(orch.interrupts).toEqual([]));

      vi.useFakeTimers();
      try {
        const reads = (client.threads.getState as Mock).mock.calls.length;
        (client.threads.getState as Mock).mockReturnValue(new Promise(() => {}));
        open()!.send(done("run-f", "3-0"));
        await flushMicrotasks(20);
        expect(client.threads.getState).toHaveBeenCalledTimes(reads + 1);

        await vi.advanceTimersByTimeAsync(9_999);
        expect(orch.interrupts).toEqual([]);
        await vi.advanceTimersByTimeAsync(1);
        expect(orch.interrupts.map((i) => i.id)).toEqual(["int-1"]);
        orch.dispose();
      } finally {
        vi.useRealTimers();
      }
    });

    it("joins another tab's answer refused as answered already, shows no error, and keeps what it answered hidden until the thread is read again", async () => {
      (client.threads.getState as Mock).mockResolvedValue(awaitingApproval);
      (client.runs.get as Mock).mockResolvedValue({ status: "pending" });
      mockJoinStream([answeredElsewhere("int-1")], Promise.resolve());
      const orch = await watching();
      let read!: (state: unknown) => void;
      (client.threads.getState as Mock).mockReturnValue(
        new Promise((resolve) => {
          read = resolve;
        })
      );

      open()!.send(started("run-b", "1-0"), {
        id: "2-0",
        event: "interrupts",
        data: { run_id: "run-b", answered: ["int-1"] },
      });
      await vi.waitFor(() =>
        expect(client.runs.joinStream).toHaveBeenCalledWith(
          "t1",
          "run-b",
          expect.anything()
        )
      );
      await vi.waitFor(() => expect(orch.isLoading).toBe(false));

      expect(orch.error).toBeUndefined();
      expect(orch.interrupts).toEqual([]);
      read(createThreadState({ messages: [message("approved")] }));
      await vi.waitFor(() =>
        expect(orch.messages).toEqual([message("approved")])
      );
      expect(orch.interrupts).toEqual([]);
      orch.dispose();
    });

    it("keeps what a joined refused answer named hidden until the thread is read again, when a throttled engine's thread stream ends the run first", async () => {
      (client.threads.getState as Mock).mockResolvedValue(awaitingApproval);
      let lookedUp!: (run: unknown) => void;
      (client.runs.get as Mock).mockReturnValue(
        new Promise((resolve) => {
          lookedUp = resolve;
        })
      );
      const refused = deferred();
      (client.runs.joinStream as Mock).mockImplementation(() => {
        open()?.send(done("run-b", "3-0"));
        return {
          async *[Symbol.asyncIterator]() {
            await refused.promise;
            yield answeredElsewhere("int-1");
          },
        };
      });
      const orch = await watching({ throttle: true });
      let read!: (state: unknown) => void;
      (client.threads.getState as Mock).mockReturnValue(
        new Promise((resolve) => {
          read = resolve;
        })
      );

      open()!.send(started("run-b", "1-0"), {
        id: "2-0",
        event: "interrupts",
        data: { run_id: "run-b", answered: ["int-1"] },
      });
      await vi.waitFor(() => expect(orch.interrupts).toEqual([]));
      lookedUp({ status: "pending" });
      await vi.waitFor(() =>
        expect(client.runs.joinStream).toHaveBeenCalledWith(
          "t1",
          "run-b",
          expect.anything()
        )
      );
      await vi.waitFor(() => expect(open()).toBeUndefined());
      refused.resolve();
      await vi.waitFor(() => expect(orch.isLoading).toBe(false));

      expect(orch.error).toBeUndefined();
      expect(orch.interrupts).toEqual([]);
      read(createThreadState({ messages: [message("approved")] }));
      await vi.waitFor(() =>
        expect(orch.messages).toEqual([message("approved")])
      );
      expect(orch.interrupts).toEqual([]);
      orch.dispose();
    });

    it("keeps an interrupt a second run answers again hidden when the read after the first run lands", async () => {
      (client.threads.getState as Mock).mockResolvedValue(awaitingApproval);
      (client.runs.get as Mock).mockReturnValue(new Promise(() => {}));
      const orch = await watching();
      open()!.send(started("run-f", "1-0"), {
        id: "2-0",
        event: "interrupts",
        data: { run_id: "run-f", answered: ["int-1"] },
      });
      await vi.waitFor(() => expect(orch.interrupts).toEqual([]));

      let readAfterRun!: (state: unknown) => void;
      (client.threads.getState as Mock).mockReturnValue(
        new Promise((resolve) => {
          readAfterRun = resolve;
        })
      );
      open()!.send(done("run-f", "3-0"), started("run-g", "4-0"), {
        id: "5-0",
        event: "interrupts",
        data: { run_id: "run-g", answered: ["int-1"] },
      });
      await vi.waitFor(() =>
        expect(client.runs.get).toHaveBeenCalledWith("t1", "run-g")
      );
      await flushMicrotasks(20);

      readAfterRun({
        ...awaitingApproval,
        values: { messages: [message("answered again")] },
      });
      await vi.waitFor(() =>
        expect(orch.messages).toEqual([message("answered again")])
      );
      await flushMicrotasks();
      expect(orch.interrupts).toEqual([]);
      orch.dispose();
    });

    it("joins nothing when the thread switches during the run lookup", async () => {
      let found!: (run: unknown) => void;
      (client.runs.get as Mock).mockReturnValue(
        new Promise((resolve) => {
          found = resolve;
        })
      );
      const orch = await watching();

      open()!.send(started("run-g", "1-0"));
      await vi.waitFor(() => expect(client.runs.get).toHaveBeenCalled());
      orch.switchThread("t2");
      found({ status: "running" });
      await flushMicrotasks(10);

      expect(client.runs.joinStream).not.toHaveBeenCalled();
      orch.dispose();
    });

    it("joins nothing when the engine is disposed during the run lookup", async () => {
      let lookedUp!: (run: unknown) => void;
      (client.runs.get as Mock).mockReturnValue(
        new Promise((resolve) => {
          lookedUp = resolve;
        })
      );
      mockJoinStream();
      const orch = await watching();
      open()!.send(started("run-b", "1-0"));
      await vi.waitFor(() => expect(client.runs.get).toHaveBeenCalled());

      orch.dispose();
      lookedUp({ status: "running" });
      await flushMicrotasks(10);

      expect(client.runs.joinStream).not.toHaveBeenCalled();
    });

    it("stays off for the orchestrator after a 404, on every thread", async () => {
      const orch = await watching();

      open()!.fail(httpError(404));
      await vi.waitFor(() => expect(open()).toBeUndefined());
      await orch.hydrate("t2");
      await flushMicrotasks(10);

      expect(connections.map((c) => c.threadId)).toEqual(["t1"]);
      orch.dispose();
    });

    it("stops for that thread only after another 4xx", async () => {
      const orch = await watching();

      open()!.fail(httpError(403));
      await vi.waitFor(() => expect(open()).toBeUndefined());
      await orch.hydrate();
      await flushMicrotasks(10);
      expect(connections).toHaveLength(1);

      await orch.hydrate("t2");
      await vi.waitFor(() => expect(open()?.threadId).toBe("t2"));
      orch.dispose();
    });

    it("opens nothing on a thread no read found", async () => {
      (client.threads.getState as Mock).mockRejectedValue(httpError(404));
      const orch = orchestrator();
      orch.initThreadId("t-missing");
      orch.activate();
      await orch.hydrationPromise;
      await flushMicrotasks(10);

      expect(connections).toEqual([]);
      orch.dispose();
    });

    it("opens on a thread no read found once its first submit created it", async () => {
      (client.threads.getState as Mock).mockRejectedValueOnce(httpError(404));
      mockRunStream(undefined, { ended: Promise.resolve() });
      const orch = orchestrator();
      orch.initThreadId("t-new");
      orch.activate();
      await orch.hydrationPromise;

      await orch.submit({ messages: [] });

      await vi.waitFor(() => expect(open()?.threadId).toBe("t-new"));
      orch.dispose();
    });

    it("opens on a new thread the server created though its run's connection dropped before any answer", async () => {
      (client.runs.stream as Mock).mockReturnValueOnce({
        [Symbol.asyncIterator]: () => ({
          next: () => Promise.reject(new TypeError("network error")),
        }),
      });
      const orch = orchestrator();
      orch.activate();

      await orch.submit({ messages: [message("a")] });

      await vi.waitFor(() => expect(open()?.threadId).toBe(orch.threadId));
      orch.dispose();
    });

    it("keeps watching the thread switched to while a missing one's run created it", async () => {
      (client.threads.getState as Mock).mockRejectedValueOnce(httpError(404));
      const created = deferred();
      mockRunStream(undefined, {
        created: created.promise,
        ended: Promise.resolve(),
      });
      const orch = orchestrator();
      orch.initThreadId("t-new");
      orch.activate();
      await orch.hydrationPromise;
      const submitted = orch.submit({ messages: [] });
      await vi.waitFor(() => expect(client.runs.stream).toHaveBeenCalled());
      await orch.hydrate("t1");
      await vi.waitFor(() => expect(open()?.threadId).toBe("t1"));

      created.resolve();
      await submitted;
      await flushMicrotasks(10);

      expect(open()?.threadId).toBe("t1");
      orch.dispose();
    });

    it.each([
      { name: "without activate()", activate: false, watchThread: undefined },
      { name: "with watchThread: false", activate: true, watchThread: false },
    ])("opens no watcher $name", async ({ activate, watchThread }) => {
      const orch = new StreamOrchestrator<TestState>(
        createOptions({ watchThread }),
        createAccessors(client)
      );
      orch.initThreadId("t1");
      if (activate) orch.activate();
      await orch.hydrationPromise;
      await flushMicrotasks(10);

      expect(connections).toEqual([]);
      orch.dispose();
    });

    it("holds one of the page's four streams while open", async () => {
      vi.resetModules();
      const fresh = await import("./orchestrator.js");
      const { ScopeRegistry, holdStream } = await import("./scoped.js");
      const orch = new fresh.StreamOrchestrator<TestState>(
        createOptions(),
        createAccessors(client)
      );
      orch.initThreadId("t1");
      orch.activate();
      await orch.hydrationPromise;
      await vi.waitFor(() => expect(open()).toBeDefined());
      const held = [holdStream(), holdStream(), holdStream()];
      const panelJoin = vi.fn(() => (async function* () {})());
      const panels = new ScopeRegistry({
        client: () =>
          ({ runs: { joinStream: panelJoin } }) as unknown as Client,
        threadId: () => "t9",
        messagesKey: () => "messages",
        reconnectOptions: () => ({}),
        canFilter: async () => true,
        rootMessageIds: () => new Set(),
        finished: () => false,
        onEvent: () => {},
      });
      try {
        panels.setRun("run-x");
        panels.acquire(["tools:a"]);
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(panelJoin).not.toHaveBeenCalled();

        orch.dispose();

        await vi.waitFor(() => expect(panelJoin).toHaveBeenCalledOnce());
      } finally {
        orch.dispose();
        panels.dispose();
        held.forEach((release) => release());
      }
    });

    it("closes the watcher on dispose", async () => {
      const orch = await watching();

      orch.dispose();

      expect(open()).toBeUndefined();
    });

    it("stop() cancels a run the watcher joined", async () => {
      (client.runs.get as Mock).mockResolvedValue({ status: "running" });
      mockJoinStream();
      const orch = await watching();

      open()!.send(started("run-h", "1-0"));
      await vi.waitFor(() => expect(orch.isLoading).toBe(true));
      await orch.stop();

      expect(client.runs.cancel).toHaveBeenCalledExactlyOnceWith("t1", "run-h");
      orch.dispose();
    });
  });

  describe("queued runs after a load", () => {
    it("shows the thread's queued runs in order and streams them once the running run ends", async () => {
      listRuns(
        [{ run_id: "run-r" }],
        [
          {
            run_id: "run-p2",
            created_at: "2026-11-11T10:00:02Z",
            kwargs: { input: { messages: [message("second")] } },
          },
          {
            run_id: "run-p1",
            created_at: "2026-11-11T10:00:01Z",
            kwargs: { input: { messages: [message("first")] } },
          },
        ]
      );
      const running = deferred();
      (client.runs.joinStream as Mock).mockImplementation(
        (_threadId: string, runId: string, payload: RunsStreamPayload) => ({
          async *[Symbol.asyncIterator]() {
            yield { event: "metadata", data: { run_id: runId } };
            if (runId === "run-r") {
              await openUntil(payload.signal, running.promise);
            }
          },
        })
      );
      const orch = orchestrator();

      orch.initThreadId("t1");
      await orch.hydrationPromise;

      expect(client.runs.list).toHaveBeenCalledWith("t1", {
        status: "pending",
        limit: 100,
        select: ["run_id", "kwargs", "created_at"],
        signal: expect.any(AbortSignal),
      });
      expect(orch.queueEntries.map((entry) => entry.id)).toEqual([
        "run-p1",
        "run-p2",
      ]);
      expect(orch.queueEntries[0].values).toEqual({
        messages: [message("first")],
      });

      running.resolve();
      await vi.waitFor(() => expect(orch.queueSize).toBe(0));
      await vi.waitFor(() =>
        expect(
          (client.runs.joinStream as Mock).mock.calls.map(([, runId]) => runId)
        ).toEqual(["run-r", "run-p1", "run-p2"])
      );
      orch.dispose();
    });

    it("a thread switch cancels the runs it queued itself, not the ones a load listed", async () => {
      listRuns(
        [{ run_id: "run-r" }],
        [
          {
            run_id: "run-p1",
            created_at: "2026-11-11T10:00:01Z",
            kwargs: { input: null },
          },
        ]
      );
      mockJoinStream();
      const orch = orchestrator();
      orch.initThreadId("t1");
      await orch.hydrationPromise;
      await vi.waitFor(() => expect(orch.isLoading).toBe(true));
      await orch.submit({ messages: [message("mine")] });
      expect(orch.queueEntries.map((entry) => entry.id)).toEqual([
        "run-p1",
        "run-1",
      ]);

      orch.switchThread("t2");

      expect(client.runs.cancel).toHaveBeenCalledExactlyOnceWith("t1", "run-1");
      orch.dispose();
    });

    it("streams a listed run in its own mode without reading it again", async () => {
      (client as unknown as { info: Mock }).info = vi.fn().mockResolvedValue({
        flags: { stream_namespaces: true, stream_lifecycle: true },
      });
      listRuns(
        [],
        [
          {
            run_id: "run-p1",
            created_at: "2026-11-11T10:00:01Z",
            kwargs: {
              input: null,
              stream_mode: ["values", "lifecycle"],
              subgraphs: true,
            },
          },
        ]
      );
      mockJoinStream([], Promise.resolve());
      const orch = orchestrator({ scopedSubagents: true });
      orch.initThreadId("t1");
      await orch.hydrationPromise;

      await vi.waitFor(() =>
        expect(client.runs.joinStream).toHaveBeenCalledWith(
          "t1",
          "run-p1",
          expect.objectContaining({ streamNamespaces: [""] })
        )
      );
      expect(client.runs.get).not.toHaveBeenCalled();
      orch.dispose();
    });

    it("a disposed engine joins none of the queued runs", async () => {
      listRuns(
        [{ run_id: "run-r" }],
        [
          {
            run_id: "run-p1",
            created_at: "2026-11-11T10:00:01Z",
            kwargs: { input: null },
          },
        ]
      );
      mockJoinStream();
      const orch = orchestrator();
      orch.initThreadId("t1");
      await orch.hydrationPromise;
      await vi.waitFor(() => expect(orch.isLoading).toBe(true));

      orch.dispose();
      await vi.waitFor(() => expect(orch.isLoading).toBe(false));
      await flushMicrotasks(10);

      expect(
        (client.runs.joinStream as Mock).mock.calls.map(([, runId]) => runId)
      ).toEqual(["run-r"]);
    });

    it("keeps the card of an answer queued before the reload hidden", async () => {
      listRuns(
        [{ run_id: "run-r" }],
        [
          {
            run_id: "run-answer",
            created_at: "2026-11-11T10:00:01Z",
            kwargs: { input: null, command: { resume: { "int-1": "yes" } } },
          },
        ]
      );
      mockJoinStream([
        {
          event: "values",
          data: {
            messages: [],
            __interrupt__: [{ id: "int-1", value: "approve?" }],
          },
        },
      ]);
      const orch = orchestrator();

      orch.initThreadId("t1");
      await orch.hydrationPromise;
      await vi.waitFor(() =>
        expect(orch.values).toHaveProperty("__interrupt__")
      );

      expect(orch.interrupts).toEqual([]);
      orch.dispose();
    });

    it.each([
      { name: "queue: local", options: { queue: "local" as const } },
      { name: "durableRuns: false", options: { durableRuns: false } },
    ])("lists no queued runs with $name", async ({ options }) => {
      const orch = orchestrator(options);

      orch.initThreadId("t1");
      await orch.hydrationPromise;

      expect(client.runs.list).not.toHaveBeenCalledWith(
        "t1",
        expect.objectContaining({ status: "pending" })
      );
      orch.dispose();
    });
  });

  describe("stateKeys", () => {
    const fixedFields = [
      "next",
      "tasks",
      "checkpoint",
      "parent_checkpoint",
      "created_at",
      "metadata",
    ];

    const selectOf = (mock: unknown, call = 0) =>
      new Set((mock as Mock).mock.calls[call].at(-1)?.select);

    it("asks getState for its own fields, the listed keys and messages", async () => {
      const orch = orchestrator({ stateKeys: ["count"] });

      orch.initThreadId("t1");
      await orch.hydrationPromise;

      expect((client.threads.getState as Mock).mock.calls[0][0]).toBe("t1");
      expect(selectOf(client.threads.getState)).toEqual(
        new Set([...fixedFields, "values.count", "values.messages"])
      );
      orch.dispose();
    });

    it("asks getHistory for the same fields with fetchStateHistory", async () => {
      const orch = orchestrator({
        stateKeys: ["count"],
        fetchStateHistory: { limit: 3 },
      });

      orch.initThreadId("t1");
      await orch.hydrationPromise;

      expect((client.threads.getHistory as Mock).mock.calls[0][1].limit).toBe(3);
      expect(selectOf(client.threads.getHistory)).toEqual(
        new Set([...fixedFields, "values.count", "values.messages"])
      );
      orch.dispose();
    });

    it("asks for a custom messagesKey, and only it with []", async () => {
      const orch = new StreamOrchestrator<TestState>(
        createOptions({ stateKeys: [] }),
        { ...createAccessors(client), getMessagesKey: () => "chat" }
      );
      orch.activate();

      orch.initThreadId("t1");
      await orch.hydrationPromise;

      expect(selectOf(client.threads.getState)).toEqual(
        new Set([...fixedFields, "values.chat"])
      );
      orch.dispose();
    });

    it("sends no select when unset", async () => {
      const orch = orchestrator({ fetchStateHistory: true });

      orch.initThreadId("t1");
      await orch.hydrationPromise;
      orch.setThreadId("t2");
      orch.dispose();

      const fresh = orchestrator();
      fresh.initThreadId("t3");
      await fresh.hydrationPromise;

      expect(client.threads.getHistory).toHaveBeenCalledWith("t1", { limit: 10 });
      expect(client.threads.getState).toHaveBeenCalledWith("t3");
      fresh.dispose();
    });

    it("shows every key when unset", async () => {
      (client.threads.getState as Mock).mockResolvedValue(
        createThreadState({
          messages: [message("m1")],
          count: 1,
          files: ["a.txt"],
        } as TestState)
      );
      const orch = orchestrator();

      orch.initThreadId("t1");
      await orch.hydrationPromise;

      expect(orch.values).toEqual({
        messages: [message("m1")],
        count: 1,
        files: ["a.txt"],
      });
      orch.dispose();
    });

    it("shows only the listed keys and messages from a server that ignores select", async () => {
      (client.threads.getState as Mock).mockResolvedValue(
        createThreadState({
          messages: [message("m1")],
          count: 1,
          files: ["a.txt"],
        } as TestState)
      );
      const orch = orchestrator({ stateKeys: ["count"] });

      orch.initThreadId("t1");
      await orch.hydrationPromise;

      expect(orch.values).toEqual({ messages: [message("m1")], count: 1 });
      orch.dispose();
    });

    it("narrows each history entry the same way", async () => {
      const full = (id: string) => ({
        ...createThreadState({
          messages: [message(id)],
          count: 1,
          files: ["a.txt"],
        } as TestState),
        checkpoint: {
          thread_id: "t1",
          checkpoint_id: id,
          checkpoint_ns: "",
          checkpoint_map: null,
        },
      });
      (client.threads.getHistory as Mock).mockResolvedValue([
        full("cp-2"),
        { ...full("cp-1"), checkpoint: { ...full("cp-1").checkpoint } },
      ]);
      const orch = orchestrator({
        stateKeys: ["count"],
        fetchStateHistory: true,
      });

      orch.initThreadId("t1");
      await orch.hydrationPromise;

      expect(
        orch.historyData.data?.map((state) => Object.keys(state.values).sort())
      ).toEqual([
        ["count", "messages"],
        ["count", "messages"],
      ]);
      orch.dispose();
    });

    it("narrows a run's streamed values, keeping its interrupts", async () => {
      const ended = deferred();
      mockRunStream(
        [
          {
            event: "values",
            data: { messages: [message("m1")], count: 2, files: ["a.txt"] },
          },
          // As langgraph sends it when the graph pauses.
          {
            event: "values",
            data: { __interrupt__: [{ id: "int-1", value: "approve?" }] },
          },
        ],
        { ended: ended.promise }
      );
      const orch = orchestrator({ stateKeys: ["count"] });
      orch.initThreadId("t1");

      void orch.submit({ messages: [] });
      await vi.waitFor(() => expect(orch.interrupts).toHaveLength(1));

      expect(Object.keys(orch.values).sort()).toEqual([
        "__interrupt__",
        "count",
        "messages",
      ]);
      expect(orch.interrupts.map((interrupt) => interrupt.id)).toEqual([
        "int-1",
      ]);
      ended.resolve();
      orch.dispose();
    });

    it.each([
      { stateKeys: [], asked: ["messages-tuple"], values: false },
      { stateKeys: ["messages"], asked: ["messages-tuple"], values: false },
      { stateKeys: [], asked: [], values: true },
      { stateKeys: [], asked: ["messages-tuple", "values"], values: true },
      { stateKeys: ["count"], asked: ["messages-tuple"], values: true },
      { stateKeys: undefined, asked: ["messages-tuple"], values: true },
    ] as const)(
      "stateKeys $stateKeys, asking for $asked: a run streams values: $values",
      async ({ stateKeys, asked, values }) => {
        mockRunStream([], { ended: Promise.resolve() });
        const orch = orchestrator({
          stateKeys: stateKeys && [...stateKeys],
        });
        orch.initThreadId("t1");

        await orch.submit({ messages: [] }, { streamMode: [...asked] });

        const streamMode = (client.runs.stream as Mock).mock.calls[0][2]
          .streamMode as string[];
        expect(streamMode.includes("values")).toBe(values);
        expect(streamMode).toEqual(expect.arrayContaining(["updates", ...asked]));
        orch.dispose();
      }
    );

    it("without values, an optimistic message is sent once its run's first step streams", async () => {
      const ended = deferred();
      mockRunStream(
        [{ event: "messages", data: [{ id: "a1", type: "ai", content: "Hi" }, {}] }],
        { ended: ended.promise }
      );
      const orch = orchestrator({ stateKeys: [] });
      orch.trackStreamMode("messages-tuple");
      orch.initThreadId("t1");
      await orch.hydrationPromise;

      const sent = orch.submit({ messages: [message("h1")] });
      const status = () =>
        orch.messageMetadataStore.getSnapshot().get("h1")?.optimisticStatus;
      expect(status()).toBe("pending");

      await vi.waitFor(() => expect(status()).toBe("sent"));
      expect(orch.isLoading).toBe(true);
      ended.resolve();
      await sent;
      orch.dispose();
    });

    it("sends an unlisted input key to the run without showing it", async () => {
      const created = deferred();
      mockRunStream([], { created: created.promise });
      const orch = orchestrator({ stateKeys: ["count"] });
      orch.initThreadId("t1");

      void orch.submit({
        messages: [message("h1")],
        count: 1,
        files: ["a.txt"],
      } as TestState);
      await vi.waitFor(() => expect(client.runs.stream).toHaveBeenCalled());

      expect(streamInput()).toMatchObject({ files: ["a.txt"] });
      expect(Object.keys(orch.values).sort()).toEqual(["count", "messages"]);
      created.resolve();
      orch.dispose();
    });

    it("narrows initialValues", () => {
      const orch = orchestrator({
        stateKeys: ["count"],
        initialValues: { messages: [], count: 0, files: [] } as TestState,
      });

      expect(orch.values).toEqual({ messages: [], count: 0 });
      orch.dispose();
    });

    it("builds the branch tree from a narrowed history", async () => {
      const checkpoint = (id: string) => ({
        thread_id: "t1",
        checkpoint_id: id,
        checkpoint_ns: "",
        checkpoint_map: null,
      });
      const state = (id: string, parent: string | null, text: string) => ({
        ...createThreadState({
          messages: [message(text)],
          files: [text],
        } as TestState),
        checkpoint: checkpoint(id),
        parent_checkpoint: parent == null ? null : checkpoint(parent),
      });
      // Two edits of the same message: two branches off cp-0.
      (client.threads.getHistory as Mock).mockResolvedValue([
        state("cp-2", "cp-0", "second"),
        state("cp-1", "cp-0", "first"),
        state("cp-0", null, "root"),
      ]);
      const orch = orchestrator({ stateKeys: [], fetchStateHistory: true });

      orch.initThreadId("t1");
      await orch.hydrationPromise;
      expect(orch.values).toEqual({ messages: [message("second")] });

      const head = orch.branchContext.branchByCheckpoint["cp-2"];
      expect(head.branchOptions).toHaveLength(2);
      orch.setBranch(head.branchOptions!.find((b) => b !== head.branch)!);
      expect(orch.values).toEqual({ messages: [message("first")] });
      orch.dispose();
    });
  });

  describe("runs 1.x started", () => {
    it.each([
      {
        server: "the Agent Server",
        kwargs: { config: { configurable: { __event_streaming_v2: true } } },
        frames: (messages: unknown[]) => [
          {
            event: "values",
            data: {
              type: "event",
              method: "values",
              params: { namespace: [], data: { messages }, interrupts: [] },
              seq: 1,
            },
          },
        ],
      },
      {
        server: "the JS dev server",
        kwargs: { __protocol_stream_run: true },
        frames: (messages: unknown[]) => [
          { event: "values", data: { messages } },
          {
            event: "messages|agent:task-1",
            data: { event: "message-start", id: "reply" },
          },
          {
            event: "updates",
            data: { node: "agent", values: { messages: messages.slice(-1) } },
          },
        ],
      },
    ])(
      "on $server, a page opened during 1.x's run keeps what it shows until that run and the one 1.x queued end, then shows the thread",
      async ({ kwargs, frames }) => {
        const [m1, a1, m2, a2] = ["m1", "a1", "m2", "a2"].map(message);
        (client.threads.getState as Mock)
          .mockResolvedValueOnce(createThreadState({ messages: [m1] }))
          .mockResolvedValueOnce(createThreadState({ messages: [m1, a1] }))
          .mockResolvedValueOnce(
            createThreadState({ messages: [m1, a1, m2, a2] })
          );
        listRuns(
          [{ run_id: "run-1", kwargs }],
          [
            {
              run_id: "run-2",
              created_at: "2026-11-13T10:00:00Z",
              kwargs: { ...kwargs, input: { messages: [m2] } },
            },
          ]
        );
        const runs = {
          "run-1": { streamed: [m1], last: [m1, a1], ended: deferred() },
          "run-2": {
            streamed: [m1, a1, m2],
            last: [m1, a1, m2, a2],
            ended: deferred(),
          },
        };
        (client.runs.joinStream as Mock).mockImplementation(async function* (
          _threadId: string,
          runId: keyof typeof runs,
          payload: RunsStreamPayload
        ) {
          const run = runs[runId];
          yield { event: "metadata", data: { run_id: runId, attempt: 1 } };
          yield* frames(run.streamed);
          await openUntil(payload.signal, run.ended.promise);
          yield* frames(run.last);
          yield { event: "end", data: { run_id: runId, status: "success" } };
        });
        const orch = orchestrator();
        const ids = () => orch.messages.map((m) => m.id);
        const shown: { keys: string[]; ids: unknown[] }[] = [];
        orch.subscribe(() =>
          shown.push({ keys: Object.keys(orch.values), ids: ids() })
        );

        orch.initThreadId("t1");
        await orch.hydrationPromise;
        await flushMicrotasks(10);
        expect(orch.isLoading, "loading during the first run").toBe(true);
        expect(ids(), "during the first run").toEqual(["m1"]);

        runs["run-1"].ended.resolve();
        await vi.waitFor(() =>
          expect(client.runs.joinStream).toHaveBeenCalledTimes(2)
        );
        await flushMicrotasks(10);
        expect(orch.isLoading, "loading during the queued run").toBe(true);
        expect(ids(), "during the queued run").toEqual(["m1", "a1"]);

        runs["run-2"].ended.resolve();
        await vi.waitFor(() => expect(orch.isLoading).toBe(false));
        expect(ids(), "after both runs").toEqual(["m1", "a1", "m2", "a2"]);
        expect(
          new Set(shown.flatMap((s) => s.keys)),
          "the keys values ever had"
        ).toEqual(new Set(["messages"]));
        const counts = shown.map((s) => s.ids.length);
        expect(counts, "messages shown at each notify").toEqual(
          [...counts].sort((a, b) => a - b)
        );
        orch.dispose();
      }
    );

    it("a subagent panel opened during 1.x's run reads its history instead of joining the run, and again when it ends", async () => {
      (client as unknown as { info: Mock }).info = vi.fn().mockResolvedValue({
        flags: { stream_lifecycle: true, stream_namespaces: true },
      });
      listRuns([
        {
          run_id: "run-1",
          kwargs: {
            stream_mode: ["values", "lifecycle"],
            subgraphs: true,
            config: { configurable: { __event_streaming_v2: true } },
          },
        },
      ]);
      const ended = deferred();
      (client.runs.joinStream as Mock).mockImplementation(async function* (
        _threadId: string,
        runId: string,
        payload: RunsStreamPayload
      ) {
        yield { event: "metadata", data: { run_id: runId, attempt: 1 } };
        await openUntil(payload.signal, ended.promise);
        yield { event: "end", data: { run_id: runId, status: "success" } };
      });
      (client.threads.getHistory as Mock)
        .mockResolvedValueOnce([createThreadState({ messages: [message("s1")] })])
        .mockResolvedValueOnce([
          createThreadState({ messages: [message("s1"), message("s2")] }),
        ]);
      const orch = orchestrator({ scopedSubagents: true });
      orch.initThreadId("t1");
      await orch.hydrationPromise;
      const panel = orch.scopes.acquire(["tools:a"]);
      const ids = () => panel.getSnapshot().messages.map((m) => m.id);

      await vi.waitFor(() => expect(ids()).toEqual(["s1"]));
      ended.resolve();
      await vi.waitFor(() => expect(ids()).toEqual(["s1", "s2"]));

      expect(client.runs.joinStream).toHaveBeenCalledOnce();
      panel.release();
      orch.dispose();
    });
  });
});
