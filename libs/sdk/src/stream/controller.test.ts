import type { Event } from "@langchain/protocol";
import { isUnknownInterruptError } from "./index.js";
import { AIMessage } from "@langchain/core/messages";
import { afterEach, describe, expect, it, vi } from "vitest";

import { StreamController } from "./controller.js";
import { toolCallsProjection } from "./projections/tool-calls.js";
import type { ThreadStream } from "../client/stream/index.js";
import { queueTask } from "../ui/utils.js";

interface State {
  messages?: unknown[];
}

function makeNeverEndingSubscription() {
  let closed = false;
  return {
    isPaused: false,
    waitForResume: vi.fn(async () => undefined),
    unsubscribe: vi.fn(async () => {
      closed = true;
    }),
    close: vi.fn(() => {
      closed = true;
    }),
    [Symbol.asyncIterator]() {
      return {
        next: async (): Promise<IteratorResult<Event>> => {
          if (!closed) {
            await new Promise((resolve) => setTimeout(resolve, 1_000));
          }
          return { done: true, value: undefined };
        },
      };
    },
  };
}

function makePushableSubscription() {
  let closed = false;
  const queue: Event[] = [];
  const pending: Array<(result: IteratorResult<Event>) => void> = [];
  let resolveStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    resolveStarted = resolve;
  });

  const close = () => {
    closed = true;
    while (pending.length > 0) {
      pending.shift()?.({ done: true, value: undefined });
    }
  };

  return {
    isPaused: false,
    waitForResume: vi.fn(async () => undefined),
    started,
    unsubscribe: vi.fn(async () => {
      close();
    }),
    close: vi.fn(close),
    push(event: Event) {
      if (closed) return;
      const resolve = pending.shift();
      if (resolve != null) {
        resolve({ done: false, value: event });
      } else {
        queue.push(event);
      }
    },
    [Symbol.asyncIterator]() {
      resolveStarted();
      return {
        next: async (): Promise<IteratorResult<Event>> => {
          const event = queue.shift();
          if (event != null) return { done: false, value: event };
          if (closed) return { done: true, value: undefined };
          return await new Promise<IteratorResult<Event>>((resolve) => {
            pending.push(resolve);
          });
        },
      };
    },
  };
}

function inputRequestedEvent(
  interruptId = "interrupt-1",
  payload: unknown = {
    actionRequests: [
      {
        name: "send_release_update_email",
        args: { to: "qa@example.com" },
      },
    ],
  },
  namespace: string[] = [],
  seq = 1
): Event {
  return {
    type: "event",
    event_id: `input-${interruptId}-${seq}`,
    seq,
    method: "input.requested",
    params: {
      namespace,
      timestamp: 0,
      data: {
        interrupt_id: interruptId,
        payload,
      },
    },
  } as Event;
}

function valuesEvent(messages: unknown[], seq: number): Event {
  return {
    type: "event",
    event_id: `values-${seq}`,
    seq,
    method: "values",
    params: {
      namespace: [],
      timestamp: 0,
      data: {
        messages,
      },
    },
  } as Event;
}

function checkpointsEvent(step: number, seq: number, id = `cp-${step}`): Event {
  return {
    type: "event",
    event_id: `checkpoints-${step}-${seq}`,
    seq,
    method: "checkpoints",
    params: {
      namespace: [],
      timestamp: 0,
      data: { id, step },
    },
  } as unknown as Event;
}

function lifecycleEvent(event: string, seq: number): Event {
  return {
    type: "event",
    event_id: `lifecycle-${event}-${seq}`,
    seq,
    method: "lifecycle",
    params: {
      namespace: [],
      timestamp: 0,
      data: { event },
    },
  } as Event;
}

function messageStartEvent(id: string, seq: number, role = "ai"): Event {
  return {
    type: "event",
    event_id: `msg-start-${id}-${seq}`,
    seq,
    method: "messages",
    params: {
      namespace: [],
      timestamp: 0,
      data: { event: "message-start", id, role },
    },
  } as unknown as Event;
}

function messageDeltaEvent(seq: number, text: string): Event {
  return {
    type: "event",
    event_id: `msg-delta-${seq}`,
    seq,
    method: "messages",
    params: {
      namespace: [],
      timestamp: 0,
      data: {
        event: "content-block-delta",
        index: 0,
        content: { type: "text", text },
      },
    },
  } as unknown as Event;
}

function runLifecycleEvent(runId: string, event: string, seq: number): Event {
  return {
    ...lifecycleEvent(event, seq),
    event_id: `synth:${runId}:lc||${event}`,
  } as Event;
}

function toolStartedEvent(toolCallId: string, seq: number): Event {
  return {
    type: "event",
    event_id: `tool-started-${toolCallId}-${seq}`,
    seq,
    method: "tools",
    params: {
      namespace: [],
      timestamp: 0,
      data: {
        event: "tool-started",
        tool_call_id: toolCallId,
        tool_name: "get_weather",
        input: { city: "sf" },
      },
    },
  } as unknown as Event;
}

function messageFinishEvent(seq: number): Event {
  return {
    type: "event",
    event_id: `msg-finish-${seq}`,
    seq,
    method: "messages",
    params: {
      namespace: [],
      timestamp: 0,
      data: { event: "message-finish", reason: "stop" },
    },
  } as unknown as Event;
}

function at(event: Event, timestamp: number): Event {
  return { ...event, params: { ...event.params, timestamp } } as Event;
}

function namespacedLifecycleEvent(
  namespace: readonly string[],
  event: "started" | "completed",
  seq: number
): Event {
  return {
    type: "event",
    event_id: `lifecycle-${namespace.join("/")}-${event}-${seq}`,
    seq,
    method: "lifecycle",
    params: {
      namespace,
      timestamp: 0,
      data: { event },
    },
  } as Event;
}

const nextTask = () => new Promise<void>((resolve) => queueTask(resolve));

// A flush timer left from before (hydrate() leaves one) would otherwise commit
// values that a test expects only the end of the run to commit.
const firePendingTimers = () =>
  new Promise((resolve) => setTimeout(resolve, 0));

async function waitForExpectation(
  assertion: () => void,
  timeoutMs = 500
): Promise<void> {
  const started = Date.now();
  let lastError: unknown;
  while (Date.now() - started < timeoutMs) {
    try {
      assertion();
      return;
    } catch (err) {
      lastError = err;
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }
  if (lastError != null) throw lastError;
}

describe("StreamController", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("mirrors root interrupts observed by the wildcard watcher into root state", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    let onEvent: ((event: Event) => void) | undefined;
    const thread = {
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn((listener: (event: Event) => void) => {
        onEvent = listener;
        return vi.fn();
      }),
      close: vi.fn(async () => undefined),
      interrupts: [],
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({ values: {}, next: ["agent"] })),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State, unknown>({
      assistantId: "human-in-the-loop",
      client: client as never,
      threadId: "thread-1",
    });
    await controller.hydrationPromise;
    expect(onEvent).toBeDefined();

    onEvent?.(inputRequestedEvent());

    const interrupt = controller.rootStore.getSnapshot().interrupt;
    expect(interrupt?.id).toBe("interrupt-1");
    expect(
      (interrupt?.value as { actionRequests?: unknown[] } | undefined)
        ?.actionRequests
    ).toEqual([
      expect.objectContaining({
        name: "send_release_update_email",
        args: { to: "qa@example.com" },
      }),
    ]);

    await controller.dispose();
  });

  it("seeds isLoading from the checkpoint's own active state, not just a live lifecycle event", async () => {
    // No lifecycle event fires in this test — only the checkpoint fetch.
    const thread = {
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn(() => vi.fn()),
      close: vi.fn(async () => undefined),
      interrupts: [],
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({ values: {}, next: ["agent"] })),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State, unknown>({
      assistantId: "human-in-the-loop",
      client: client as never,
      threadId: "thread-1",
    });
    await controller.hydrationPromise;

    expect(controller.rootStore.getSnapshot().isLoading).toBe(true);

    await controller.dispose();
  });

  it("does NOT seed isLoading for a thread merely parked at an unresolved interrupt", async () => {
    // `next` is non-empty here too (LangGraph keeps the interrupted node
    // listed until resumed) — only `tasks[].interrupts` tells this apart
    // from the previous test's genuinely-running case.
    const thread = {
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn(() => vi.fn()),
      close: vi.fn(async () => undefined),
      interrupts: [],
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({
          values: {},
          next: ["ask"],
          tasks: [
            { interrupts: [{ id: "parked-1", value: { question: "ok?" } }] },
          ],
        })),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State, unknown>({
      assistantId: "human-in-the-loop",
      client: client as never,
      threadId: "thread-1",
    });
    await controller.hydrationPromise;

    expect(controller.rootStore.getSnapshot().isLoading).toBe(false);
    expect(controller.rootStore.getSnapshot().interrupts.map((i) => i.id)).toEqual(
      ["parked-1"]
    );

    await controller.dispose();
  });

  it("starts the root pump for an active thread with a server-backed queue adapter", async () => {
    // AgentServerQueueAdapter's own getThread callback also calls
    // #ensureThread(threadId, true) — it must not win the race and
    // permanently defer the pump for a thread that's actually active.
    const thread = {
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn(() => vi.fn()),
      close: vi.fn(async () => undefined),
      interrupts: [],
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({ values: {}, next: ["agent"] })),
        stream: vi.fn(() => thread),
      },
      runs: {
        create: vi.fn(),
        list: vi.fn(async () => []),
        cancel: vi.fn(),
      },
    };

    const controller = new StreamController<State, unknown>({
      assistantId: "human-in-the-loop",
      client: client as never,
      threadId: "thread-1",
      queue: "server",
    });
    await controller.hydrationPromise;

    expect(thread.subscribe).toHaveBeenCalled();
    expect(controller.rootStore.getSnapshot().isLoading).toBe(true);

    await controller.dispose();
  });

  it("normalizes Python snake_case HITL interrupt payloads in root state", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    let onEvent: ((event: Event) => void) | undefined;
    const thread = {
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn((listener: (event: Event) => void) => {
        onEvent = listener;
        return vi.fn();
      }),
      close: vi.fn(async () => undefined),
      interrupts: [],
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({ values: {}, next: ["agent"] })),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State, unknown>({
      assistantId: "human-in-the-loop",
      client: client as never,
      threadId: "thread-1",
    });
    await controller.hydrationPromise;

    onEvent?.(
      inputRequestedEvent("interrupt-py", {
        action_requests: [
          {
            name: "send_email",
            args: { to: "team@acme.com" },
            description: "Review email before sending",
          },
        ],
        review_configs: [
          {
            action_name: "send_email",
            allowed_decisions: ["approve", "edit", "reject"],
          },
        ],
      })
    );

    const value = controller.rootStore.getSnapshot().interrupt?.value as Record<
      string,
      unknown
    >;
    expect(value.actionRequests).toEqual([
      expect.objectContaining({
        name: "send_email",
        args: { to: "team@acme.com" },
        description: "Review email before sending",
      }),
    ]);
    expect(value.reviewConfigs).toEqual([
      expect.objectContaining({
        allowedDecisions: ["approve", "edit", "reject"],
      }),
    ]);

    await controller.dispose();
  });

  it("continues root processing when discovery subscribers throw", async () => {
    const rootSubscription = makePushableSubscription();
    const thread = {
      subscribe: vi.fn(async () => rootSubscription),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn(() => vi.fn()),
      close: vi.fn(async () => undefined),
      interrupts: [],
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({ values: {}, next: ["agent"] })),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State, unknown>({
      assistantId: "deep-agent",
      client: client as never,
      threadId: "thread-1",
    });
    await controller.hydrationPromise;
    await waitForExpectation(() => {
      expect(thread.subscribe).toHaveBeenCalled();
    });
    await rootSubscription.started;

    const unsubscribe = controller.subagentStore.subscribe(() => {
      throw new Error("subscriber failed");
    });

    rootSubscription.push(
      valuesEvent(
        [
          { type: "human", content: "run deep agent", id: "human-1" },
          {
            type: "ai",
            id: "ai-1",
            content: "",
            tool_calls: [
              {
                id: "toolu_1",
                name: "task",
                args: {
                  subagent_type: "researcher",
                  description: "research spring rain",
                },
                type: "tool_call",
              },
            ],
          },
        ],
        1
      )
    );

    await waitForExpectation(() => {
      expect(controller.rootStore.getSnapshot().messages).toHaveLength(2);
    });

    rootSubscription.push(
      valuesEvent(
        [
          { type: "human", content: "run deep agent", id: "human-1" },
          {
            type: "ai",
            id: "ai-1",
            content: "",
            tool_calls: [
              {
                id: "toolu_1",
                name: "task",
                args: {
                  subagent_type: "researcher",
                  description: "research spring rain",
                },
                type: "tool_call",
              },
            ],
          },
          {
            type: "ai",
            id: "ai-final",
            content: "Final answer",
          },
        ],
        2
      )
    );

    await waitForExpectation(() => {
      expect(controller.rootStore.getSnapshot().messages).toHaveLength(3);
    });

    unsubscribe();
    await controller.dispose();
  });

  it("does not drop hydrate-seeded tail messages when the root pump replays an older checkpoint", async () => {
    // Reconnect to an active thread whose getState() already carries the
    // finished message tail (human → ai(tool) → tool → ai(final)). The
    // root pump then replays the run from an earlier checkpoint whose
    // values snapshot only has the first two messages. The earlier
    // (older) snapshot must NOT be treated as a removal of the seeded
    // tail — otherwise the final assistant message vanishes after the
    // /events replay lands, exactly the deep-agent reconnect symptom.
    const rootSubscription = makePushableSubscription();
    const thread = {
      subscribe: vi.fn(async () => rootSubscription),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn(() => vi.fn()),
      close: vi.fn(async () => undefined),
      interrupts: [],
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const seededMessages = [
      { type: "human", content: "compare frameworks", id: "human-1" },
      {
        type: "ai",
        id: "ai-1",
        content: "",
        tool_calls: [
          {
            id: "toolu_1",
            name: "task",
            args: { subagent_type: "researcher", description: "react" },
            type: "tool_call",
          },
        ],
      },
      { type: "tool", id: "tool-1", content: "react facts", tool_call_id: "toolu_1" },
      { type: "ai", id: "ai-final", content: "All workers completed." },
    ];
    const client = {
      threads: {
        getState: vi.fn(async () => ({
          values: { messages: seededMessages },
          next: ["agent"],
          checkpoint: { checkpoint_id: "cp-latest" },
          metadata: { step: 5 },
        })),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State, unknown>({
      assistantId: "deep-agent",
      client: client as never,
      threadId: "thread-1",
    });
    await controller.hydrationPromise;
    await waitForExpectation(() => {
      expect(controller.rootStore.getSnapshot().messages).toHaveLength(4);
    });
    await rootSubscription.started;

    // Older replay checkpoint (step 1): only the first two messages
    // exist yet. The seed carried the latest step (5), so this is stale.
    rootSubscription.push(checkpointsEvent(1, 1));
    rootSubscription.push(
      valuesEvent([seededMessages[0], seededMessages[1]], 2)
    );

    // Give the projection's macrotask flush time to (incorrectly) drop.
    await new Promise((r) => setTimeout(r, 50));

    // The seeded tail (tool-1, ai-final) must survive the older snapshot.
    await waitForExpectation(() => {
      const ids = controller.rootStore
        .getSnapshot()
        .messages.map((m) => (m as { id?: string }).id);
      expect(ids).toContain("ai-final");
      expect(ids).toContain("tool-1");
    });

    await controller.dispose();
  });

  it("fires onCompleted without runId for re-attached run terminals", async () => {
    const rootSubscription = makePushableSubscription();
    const onCompleted = vi.fn();
    const thread = {
      subscribe: vi.fn(async () => rootSubscription),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn(() => vi.fn()),
      close: vi.fn(async () => undefined),
      interrupts: [],
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({ values: {}, next: ["agent"] })),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State, unknown>({
      assistantId: "deep-agent",
      client: client as never,
      threadId: "thread-1",
      onCompleted,
    });
    await controller.hydrationPromise;
    await waitForExpectation(() => {
      expect(thread.subscribe).toHaveBeenCalled();
    });
    await rootSubscription.started;

    rootSubscription.push(lifecycleEvent("running", 1));
    await waitForExpectation(() => {
      expect(controller.rootStore.getSnapshot().isLoading).toBe(true);
    });

    rootSubscription.push(lifecycleEvent("completed", 2));
    await waitForExpectation(() => {
      expect(onCompleted).toHaveBeenCalledWith({ reason: "success" });
    });

    await controller.dispose();
  });

  it("ends an observed run with its last values when other code clears every pending timer", async () => {
    const rootSubscription = makePushableSubscription();
    const onCompleted = vi.fn();
    const thread = {
      subscribe: vi.fn(async () => rootSubscription),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn(() => vi.fn()),
      close: vi.fn(async () => undefined),
      interrupts: [],
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({ values: {}, next: ["agent"] })),
        stream: vi.fn(() => thread),
      },
    };
    const controller = new StreamController<State, unknown>({
      assistantId: "deep-agent",
      client: client as never,
      threadId: "thread-1",
      onCompleted,
    });
    await controller.hydrationPromise;
    await rootSubscription.started;
    rootSubscription.push(lifecycleEvent("running", 1));
    await waitForExpectation(() => {
      expect(controller.rootStore.getSnapshot().isLoading).toBe(true);
    });
    const messageIdsWhenIdle: unknown[][] = [];
    controller.rootStore.subscribe(() => {
      const snapshot = controller.rootStore.getSnapshot();
      if (!snapshot.isLoading) {
        messageIdsWhenIdle.push(snapshot.messages.map((m) => m.id));
      }
    });

    await firePendingTimers();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    rootSubscription.push(
      valuesEvent([{ type: "ai", id: "ai-1", content: "done" }], 2)
    );
    rootSubscription.push(lifecycleEvent("completed", 3));
    await nextTask();
    vi.clearAllTimers();
    vi.useRealTimers();

    await waitForExpectation(() => {
      expect(onCompleted).toHaveBeenCalledWith({ reason: "success" });
    });
    expect(messageIdsWhenIdle[0]).toEqual(["ai-1"]);

    await controller.dispose();
  });

  it("settles submit() with the run's last values when other code clears every pending timer", async () => {
    const rootSubscription = makePushableSubscription();
    const thread = {
      subscribe: vi.fn(async () => rootSubscription),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn(() => vi.fn()),
      close: vi.fn(async () => undefined),
      interrupts: [],
      submitRun: vi.fn(async () => ({ run_id: "run-1" })),
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({
          values: { messages: [] },
          next: [],
          tasks: [],
        })),
        getHistory: vi.fn(async () => []),
        stream: vi.fn(() => thread),
      },
    };
    const controller = new StreamController<State>({
      assistantId: "agent",
      client: client as never,
      threadId: "thread-idle",
    });
    await controller.hydrationPromise;

    const submitted = controller.submit({ messages: [] });
    await rootSubscription.started;
    const messageIdsWhenIdle: unknown[][] = [];
    controller.rootStore.subscribe(() => {
      const snapshot = controller.rootStore.getSnapshot();
      if (!snapshot.isLoading) {
        messageIdsWhenIdle.push(snapshot.messages.map((m) => m.id));
      }
    });

    await firePendingTimers();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    rootSubscription.push(runLifecycleEvent("run-1", "running", 1));
    rootSubscription.push(
      valuesEvent([{ type: "ai", id: "ai-1", content: "done" }], 2)
    );
    rootSubscription.push(runLifecycleEvent("run-1", "completed", 3));
    await nextTask();
    vi.clearAllTimers();
    vi.useRealTimers();

    await waitForExpectation(() => {
      expect(controller.rootStore.getSnapshot().isLoading).toBe(false);
    });
    await submitted;
    expect(messageIdsWhenIdle[0]).toEqual(["ai-1"]);

    await controller.dispose();
  });

  it("settles submit() when a store listener throws on the run's last values", async () => {
    const rootSubscription = makePushableSubscription();
    const thread = {
      subscribe: vi.fn(async () => rootSubscription),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn(() => vi.fn()),
      close: vi.fn(async () => undefined),
      interrupts: [],
      submitRun: vi.fn(async () => ({ run_id: "run-1" })),
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({
          values: { messages: [] },
          next: [],
          tasks: [],
        })),
        getHistory: vi.fn(async () => []),
        stream: vi.fn(() => thread),
      },
    };
    const controller = new StreamController<State>({
      assistantId: "agent",
      client: client as never,
      threadId: "thread-idle",
    });
    await controller.hydrationPromise;

    const submitted = controller.submit({ messages: [] });
    await rootSubscription.started;
    let thrown = false;
    controller.rootStore.subscribe(() => {
      if (!thrown && controller.rootStore.getSnapshot().messages.length > 0) {
        thrown = true;
        throw new Error("listener failed");
      }
    });

    await firePendingTimers();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    rootSubscription.push(runLifecycleEvent("run-1", "running", 1));
    rootSubscription.push(
      valuesEvent([{ type: "ai", id: "ai-1", content: "done" }], 2)
    );
    rootSubscription.push(runLifecycleEvent("run-1", "completed", 3));
    await nextTask();
    vi.useRealTimers();

    await waitForExpectation(() => {
      expect(controller.rootStore.getSnapshot().isLoading).toBe(false);
    });
    await submitted;
    expect(thrown).toBe(true);

    await controller.dispose();
  });

  it("calls onCompleted after the run's last values land when the next run starts at once", async () => {
    const rootSubscription = makePushableSubscription();
    const messageIdsOnCompleted: unknown[][] = [];
    const thread = {
      subscribe: vi.fn(async () => rootSubscription),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn(() => vi.fn()),
      close: vi.fn(async () => undefined),
      interrupts: [],
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({ values: {}, next: ["agent"] })),
        stream: vi.fn(() => thread),
      },
    };
    const controller: StreamController<State, unknown> = new StreamController<
      State,
      unknown
    >({
      assistantId: "deep-agent",
      client: client as never,
      threadId: "thread-1",
      onCompleted: () => {
        messageIdsOnCompleted.push(
          controller.rootStore.getSnapshot().messages.map((m) => m.id)
        );
      },
    });
    await controller.hydrationPromise;
    await rootSubscription.started;
    rootSubscription.push(runLifecycleEvent("run-1", "running", 1));
    await waitForExpectation(() => {
      expect(controller.rootStore.getSnapshot().isLoading).toBe(true);
    });

    await firePendingTimers();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    rootSubscription.push(
      valuesEvent([{ type: "ai", id: "ai-1", content: "done" }], 2)
    );
    rootSubscription.push(runLifecycleEvent("run-1", "completed", 3));
    rootSubscription.push(runLifecycleEvent("run-2", "running", 4));
    await nextTask();
    vi.useRealTimers();

    await waitForExpectation(() => {
      expect(messageIdsOnCompleted).toEqual([["ai-1"]]);
    });

    await controller.dispose();
  });

  it("prefers transport.getState over client.threads.getState", async () => {
    const thread = {
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn(() => vi.fn()),
      close: vi.fn(async () => undefined),
      interrupts: [],
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const transportGetState = vi.fn(async () => ({
      values: { messages: [{ type: "human", content: "from transport" }] },
      next: [],
      tasks: [],
    }));
    const clientGetState = vi.fn(async () => {
      throw new Error("client getState should not run");
    });
    const client = {
      threads: {
        getState: clientGetState,
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State, unknown>({
      assistantId: "custom-backend",
      client: client as never,
      threadId: "thread-transport",
      transport: { getState: transportGetState } as never,
    });
    await controller.hydrationPromise;

    expect(transportGetState).toHaveBeenCalledTimes(1);
    expect(clientGetState).not.toHaveBeenCalled();

    await controller.dispose();
  });

  it("hydrate seeds rootStore.interrupts from getState tasks", async () => {
    let onEvent: ((event: Event) => void) | undefined;
    const thread = {
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn((listener: (event: Event) => void) => {
        onEvent = listener;
        return vi.fn();
      }),
      close: vi.fn(async () => undefined),
      interrupts: [],
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({
          values: {},
          tasks: [
            {
              interrupts: [
                { id: "active-1", value: { question: "approve?" } },
                { id: "active-2", value: { question: "verify?" } },
              ],
            },
          ],
        })),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State, unknown>({
      assistantId: "human-in-the-loop",
      client: client as never,
      threadId: "thread-active",
    });
    await controller.hydrationPromise;
    expect(onEvent).toBeDefined();

    const snapshot = controller.rootStore.getSnapshot();
    expect(snapshot.interrupts.map((i) => i.id)).toEqual([
      "active-1",
      "active-2",
    ]);
    expect(snapshot.interrupt?.id).toBe("active-1");

    await controller.dispose();
  });

  it("mirrors nested input.requested into rootStore.interrupts with namespace", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    let onEvent: ((event: Event) => void) | undefined;
    const thread = {
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn((listener: (event: Event) => void) => {
        onEvent = listener;
        return vi.fn();
      }),
      close: vi.fn(async () => undefined),
      interrupts: [],
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({ values: {}, next: ["agent"] })),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State, unknown>({
      assistantId: "human-in-the-loop",
      client: client as never,
      threadId: "thread-nested",
    });
    await controller.hydrationPromise;
    expect(onEvent).toBeDefined();

    const nestedNs = ["tools:task-abc"];
    onEvent?.(
      inputRequestedEvent(
        "nested-int-1",
        { prompt: "Approve nested action?" },
        nestedNs
      )
    );

    const snapshot = controller.rootStore.getSnapshot();
    expect(snapshot.interrupts).toHaveLength(1);
    expect(snapshot.interrupt?.id).toBe("nested-int-1");
    expect(snapshot.interrupt?.namespace).toEqual(nestedNs);
    expect(snapshot.interrupt?.value).toEqual({
      prompt: "Approve nested action?",
    });

    await controller.dispose();
  });

  it("hydrate seeds nested task interrupt namespaces from checkpoint_ns", async () => {
    const thread = {
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn(() => vi.fn()),
      close: vi.fn(async () => undefined),
      interrupts: [],
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({
          values: {},
          tasks: [
            {
              checkpoint: {
                checkpoint_ns: "child:u1|inner:u2",
              },
              interrupts: [
                { id: "nested-active", value: { prompt: "nested?" } },
              ],
            },
            {
              interrupts: [{ id: "root-active", value: { prompt: "root?" } }],
            },
          ],
        })),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State, unknown>({
      assistantId: "human-in-the-loop",
      client: client as never,
      threadId: "thread-hydrate-ns",
    });
    await controller.hydrationPromise;

    const snapshot = controller.rootStore.getSnapshot();
    expect(snapshot.interrupts.map((i) => i.id)).toEqual([
      "nested-active",
      "root-active",
    ]);
    expect(snapshot.interrupts[0]?.namespace).toEqual(["child:u1", "inner:u2"]);
    expect(snapshot.interrupts[1]?.namespace).toEqual([]);

    await controller.dispose();
  });

  it("respond() resolves nested namespace from thread.interrupts when only interruptId is passed", async () => {
    const nestedNs = ["tools:call-xyz"];
    const respondInput = vi.fn(async () => undefined);
    const thread = {
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn(() => vi.fn()),
      close: vi.fn(async () => undefined),
      interrupts: [
        {
          interruptId: "nested-int",
          payload: { prompt: "Approve?" },
          namespace: nestedNs,
        },
      ],
      respondInput,
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({
          values: {},
          tasks: [
            {
              checkpoint: { checkpoint_ns: "tools:call-xyz" },
              interrupts: [{ id: "nested-int", value: { prompt: "Approve?" } }],
            },
          ],
        })),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State, { prompt: string }>({
      assistantId: "interrupt_graph",
      client: client as never,
      threadId: "thread-nested-respond",
    });
    await controller.hydrationPromise;

    await controller.respond(
      { approved: true },
      { interruptId: "nested-int" }
    );
    expect(respondInput).toHaveBeenCalledWith(
      expect.objectContaining({
        interrupt_id: "nested-int",
        namespace: nestedNs,
        response: { approved: true },
      }), { strictResume: undefined }
    );

    await controller.dispose();
  });

  it("filters replayed input.requested for resolved interrupts", async () => {
    let onEvent: ((event: Event) => void) | undefined;
    const thread = {
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn((listener: (event: Event) => void) => {
        onEvent = listener;
        return vi.fn();
      }),
      close: vi.fn(async () => undefined),
      interrupts: [],
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({
          values: {},
          // Server reports interrupt-active as the only currently-
          // pending interrupt. The historical interrupt-resolved id
          // is no longer present because it has been responded to.
          tasks: [
            { interrupts: [{ id: "interrupt-active", value: {} }] },
          ],
        })),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State, unknown>({
      assistantId: "human-in-the-loop",
      client: client as never,
      threadId: "thread-1",
    });
    await controller.hydrationPromise;
    expect(onEvent).toBeDefined();

    // SSE replay surfaces a historical input.requested for the
    // already-resolved interrupt. The allowlist must drop it.
    onEvent?.(inputRequestedEvent("interrupt-resolved"));
    expect(
      controller.rootStore.getSnapshot().interrupts.map((i) => i.id)
    ).toEqual(["interrupt-active"]);

    // Replay of the still-active interrupt is allowed (dedup keeps
    // the list stable since hydrate already seeded it).
    onEvent?.(inputRequestedEvent("interrupt-active"));
    expect(
      controller.rootStore.getSnapshot().interrupts.map((i) => i.id)
    ).toEqual(["interrupt-active"]);

    await controller.dispose();
  });

  function passiveRejoinFixture(
    states: Array<Record<string, unknown> | Error>
  ): {
    controller: StreamController<State, unknown>;
    emit: (event: Event) => void;
    getState: ReturnType<typeof vi.fn>;
  } {
    let onEvent: ((event: Event) => void) | undefined;
    const thread = {
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn((listener: (event: Event) => void) => {
        onEvent = listener;
        return vi.fn();
      }),
      close: vi.fn(async () => undefined),
      interrupts: [],
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    let calls = 0;
    const getState = vi.fn(async () => {
      const state = states[Math.min(calls, states.length - 1)];
      calls += 1;
      if (state instanceof Error) throw state;
      return state;
    });
    const client = {
      threads: { getState, stream: vi.fn(() => thread) },
    };
    const controller = new StreamController<State, unknown>({
      assistantId: "human-in-the-loop",
      client: client as never,
      threadId: "thread-passive-rejoin",
    });
    return { controller, emit: (event) => onEvent?.(event), getState };
  }

  const runningAtRefresh = {
    values: {},
    next: ["ask"],
    tasks: [],
    checkpoint: { checkpoint_id: "checkpoint-at-refresh" },
  };
  const interruptedOn = (id: string) => ({
    values: {},
    next: ["ask"],
    tasks: [{ interrupts: [{ id, value: { question: "approve?" } }] }],
    checkpoint: { checkpoint_id: "checkpoint-after-refresh" },
  });
  const finishedIdle = { values: {}, next: [], tasks: [] };

  it("shows an interrupt raised after a passive rejoin without a checkpoints event", async () => {
    const { controller, emit, getState } = passiveRejoinFixture([
      runningAtRefresh,
      interruptedOn("raised-after-refresh"),
    ]);
    await controller.hydrationPromise;

    emit(inputRequestedEvent("raised-after-refresh", {}, [], 12));
    expect(controller.rootStore.getSnapshot().interrupts).toEqual([]);

    emit(lifecycleEvent("interrupted", 13));
    await waitForExpectation(() => {
      expect(
        controller.rootStore.getSnapshot().interrupts.map((item) => item.id)
      ).toEqual(["raised-after-refresh"]);
    });
    expect(getState).toHaveBeenCalledTimes(2);

    await controller.dispose();
  });

  it("waits for the server to commit the interrupt before showing it", async () => {
    const { controller, emit, getState } = passiveRejoinFixture([
      runningAtRefresh,
      runningAtRefresh,
      interruptedOn("raised-after-refresh"),
    ]);
    await controller.hydrationPromise;

    emit(inputRequestedEvent("raised-after-refresh", {}, [], 12));
    emit(lifecycleEvent("interrupted", 13));
    await waitForExpectation(() => {
      expect(
        controller.rootStore.getSnapshot().interrupts.map((item) => item.id)
      ).toEqual(["raised-after-refresh"]);
    }, 3_000);
    expect(getState).toHaveBeenCalledTimes(3);

    await controller.dispose();
  });

  it("retries a failed state fetch while settling parked interrupts", async () => {
    const { controller, emit, getState } = passiveRejoinFixture([
      runningAtRefresh,
      new Error("502 from the load balancer"),
      interruptedOn("raised-after-refresh"),
    ]);
    await controller.hydrationPromise;

    emit(inputRequestedEvent("raised-after-refresh", {}, [], 12));
    emit(lifecycleEvent("interrupted", 13));
    await waitForExpectation(() => {
      expect(
        controller.rootStore.getSnapshot().interrupts.map((item) => item.id)
      ).toEqual(["raised-after-refresh"]);
    }, 3_000);
    expect(getState).toHaveBeenCalledTimes(3);

    await controller.dispose();
  });

  it("shows an interrupt raised after a passive rejoin when other code clears the poll's timer", async () => {
    const { controller, emit, getState } = passiveRejoinFixture([
      runningAtRefresh,
      runningAtRefresh,
      interruptedOn("raised-after-refresh"),
    ]);
    await controller.hydrationPromise;
    await new Promise<void>((resolve) => queueTask(resolve));

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    emit(inputRequestedEvent("raised-after-refresh", {}, [], 12));
    emit(lifecycleEvent("interrupted", 13));
    await new Promise<void>((resolve) => queueTask(resolve));
    expect(getState).toHaveBeenCalledTimes(2);
    vi.clearAllTimers();
    vi.useRealTimers();

    await waitForExpectation(() => {
      expect(
        controller.rootStore.getSnapshot().interrupts.map((item) => item.id)
      ).toEqual(["raised-after-refresh"]);
    }, 3_000);

    await controller.dispose();
  });

  it("survives StrictMode's remount, and the last release disposes even when other code clears every pending timer", async () => {
    const thread = {
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn(() => vi.fn()),
      close: vi.fn(async () => undefined),
      interrupts: [],
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({ values: {}, next: [], tasks: [] })),
        stream: vi.fn(() => thread),
      },
    };
    const controller = new StreamController<State, unknown>({
      assistantId: "agent",
      client: client as never,
      threadId: "thread-1",
    });
    await controller.hydrationPromise;

    controller.activate()();
    const release = controller.activate();
    await new Promise<void>((resolve) => queueTask(resolve));
    expect(thread.close).not.toHaveBeenCalled();

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    release();
    vi.clearAllTimers();
    vi.useRealTimers();

    await waitForExpectation(() => expect(thread.close).toHaveBeenCalled());
  });

  it("drops replayed interrupts the server no longer lists", async () => {
    const { controller, emit, getState } = passiveRejoinFixture([
      runningAtRefresh,
      finishedIdle,
    ]);
    await controller.hydrationPromise;

    emit(inputRequestedEvent("resolved-long-ago", {}, [], 3));
    emit(lifecycleEvent("interrupted", 4));
    await waitForExpectation(() => expect(getState).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(controller.rootStore.getSnapshot().interrupts).toEqual([]);

    emit(lifecycleEvent("interrupted", 5));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(getState).toHaveBeenCalledTimes(2);

    await controller.dispose();
  });

  it("filters replayed interrupts while accepting newer interrupts after submit", async () => {
    const eventListeners = new Set<(event: Event) => void>();
    let resolveSubmit: (() => void) | undefined;
    const ordering: ThreadStream["ordering"] = {};
    const thread = {
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn((listener: (event: Event) => void) => {
        eventListeners.add(listener);
        return vi.fn(() => {
          eventListeners.delete(listener);
        });
      }),
      close: vi.fn(async () => undefined),
      interrupts: [],
      ordering,
      submitRun: vi.fn(async () => {
        await new Promise<void>((resolve) => {
          resolveSubmit = resolve;
        });
        ordering.lastAppliedThroughSeq = 10;
        return { run_id: "run-new" };
      }),
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({
          values: {},
          // The previous interrupt was already answered, so server state has
          // no pending interrupts when this finished thread is hydrated.
          tasks: [],
        })),
        stream: vi.fn(() => thread),
      },
    };

    const onCreated = vi.fn();
    const controller = new StreamController<State, unknown>({
      assistantId: "human-in-the-loop",
      client: client as never,
      threadId: "thread-new-live",
      onCreated,
    });
    await controller.hydrationPromise;

    const submitPromise = controller.submit(null);
    await waitForExpectation(() => expect(resolveSubmit).toBeDefined());

    // The root stream can replay old events while run.start is in flight.
    // They must remain filtered before the command response establishes
    // its sequence barrier.
    const emit = (event: Event) => {
      for (const listener of eventListeners) listener(event);
    };
    emit(inputRequestedEvent("resolved-before-dispatch", {}, [], 2));
    emit(inputRequestedEvent("live-before-dispatch-response", {}, [], 11));
    expect(
      controller.rootStore.getSnapshot().interrupts.map((i) => i.id)
    ).toEqual([]);

    resolveSubmit?.();
    await waitForExpectation(() => expect(onCreated).toHaveBeenCalled());

    // Replay can continue after run.start returns. Events at or below
    // applied_through_seq are historical; newer events belong to the new run.
    emit(inputRequestedEvent("resolved-after-dispatch", {}, [], 3));
    emit(inputRequestedEvent("brand-new-interrupt", {}, [], 12));

    expect(
      controller.rootStore.getSnapshot().interrupts.map((i) => i.id)
    ).toEqual(["live-before-dispatch-response", "brand-new-interrupt"]);

    await controller.dispose();
    await submitPromise;
  });

  it("does not hide the active run's interrupt when a follow-up submit is enqueued", async () => {
    const eventListeners = new Set<(event: Event) => void>();
    let resolveSubmit: (() => void) | undefined;
    const ordering: ThreadStream["ordering"] = {};
    const thread = {
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn((listener: (event: Event) => void) => {
        eventListeners.add(listener);
        return vi.fn(() => {
          eventListeners.delete(listener);
        });
      }),
      close: vi.fn(async () => undefined),
      interrupts: [],
      ordering,
      submitRun: vi.fn(async () => {
        await new Promise<void>((resolve) => {
          resolveSubmit = resolve;
        });
        ordering.lastAppliedThroughSeq = 10;
        return { run_id: "run-active" };
      }),
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({ values: {}, tasks: [] })),
        stream: vi.fn(() => thread),
      },
    };

    const onCreated = vi.fn();
    const controller = new StreamController<State, unknown>({
      assistantId: "human-in-the-loop",
      client: client as never,
      threadId: "thread-enqueue-interrupt",
      onCreated,
    });
    await controller.hydrationPromise;

    const first = controller.submit(null);
    await waitForExpectation(() => expect(resolveSubmit).toBeDefined());
    resolveSubmit?.();
    await waitForExpectation(() => expect(onCreated).toHaveBeenCalled());

    await controller.submit(null, { multitaskStrategy: "enqueue" });

    const emit = (event: Event) => {
      for (const listener of eventListeners) listener(event);
    };
    emit(inputRequestedEvent("live-from-active-run", {}, [], 12));
    expect(
      controller.rootStore.getSnapshot().interrupts.map((i) => i.id)
    ).toEqual(["live-from-active-run"]);

    emit(lifecycleEvent("interrupted", 13));
    await controller.dispose();
    await first;
  });

  it("keeps a live interrupt when the run interrupts before run.start returns", async () => {
    const eventListeners = new Set<(event: Event) => void>();
    let resolveSubmit: (() => void) | undefined;
    const ordering: ThreadStream["ordering"] = {};
    const thread = {
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn((listener: (event: Event) => void) => {
        eventListeners.add(listener);
        return vi.fn(() => {
          eventListeners.delete(listener);
        });
      }),
      close: vi.fn(async () => undefined),
      interrupts: [],
      ordering,
      submitRun: vi.fn(async () => {
        await new Promise<void>((resolve) => {
          resolveSubmit = resolve;
        });
        ordering.lastAppliedThroughSeq = 10;
        return { run_id: "run-fast-interrupt" };
      }),
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({ values: {}, tasks: [] })),
        stream: vi.fn(() => thread),
      },
    };

    const onCreated = vi.fn();
    const controller = new StreamController<State, unknown>({
      assistantId: "human-in-the-loop",
      client: client as never,
      threadId: "thread-fast-interrupt",
      onCreated,
    });
    await controller.hydrationPromise;

    const submitPromise = controller.submit(null);
    await waitForExpectation(() => expect(resolveSubmit).toBeDefined());

    const emit = (event: Event) => {
      for (const listener of eventListeners) listener(event);
    };
    emit(inputRequestedEvent("fast-interrupt", {}, [], 11));
    emit(lifecycleEvent("interrupted", 12));

    await waitForExpectation(() => {
      expect(controller.rootStore.getSnapshot().isLoading).toBe(false);
    });
    expect(
      controller.rootStore.getSnapshot().interrupts.map((i) => i.id)
    ).toEqual([]);

    resolveSubmit?.();
    await waitForExpectation(() => expect(onCreated).toHaveBeenCalled());
    expect(
      controller.rootStore.getSnapshot().interrupts.map((i) => i.id)
    ).toEqual(["fast-interrupt"]);

    await controller.dispose();
    await submitPromise;
  });

  it("filters replayed interrupts while accepting newer interrupts after respond", async () => {
    // Fan out to every registered listener — respond()'s background
    // terminal watch also calls thread.onEvent, and a single-slot
    // capture would overwrite the wildcard that mirrors interrupts.
    const eventListeners = new Set<(event: Event) => void>();
    const ordering: ThreadStream["ordering"] = {};
    const respondInput = vi.fn(async () => {
      ordering.lastAppliedThroughSeq = 10;
    });
    const thread = {
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn((listener: (event: Event) => void) => {
        eventListeners.add(listener);
        return vi.fn(() => {
          eventListeners.delete(listener);
        });
      }),
      close: vi.fn(async () => undefined),
      ordering,
      interrupts: [
        {
          interruptId: "old-interrupt",
          payload: { prompt: "Approve?" },
          namespace: [],
        },
      ],
      respondInput,
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({
          values: {},
          tasks: [
            {
              interrupts: [
                { id: "old-interrupt", value: { prompt: "Approve?" } },
              ],
            },
          ],
        })),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State, { prompt: string }>({
      assistantId: "human-in-the-loop",
      client: client as never,
      threadId: "thread-respond-new-live",
    });
    await controller.hydrationPromise;
    expect(eventListeners.size).toBeGreaterThan(0);

    await controller.respond({ approved: true });
    expect(respondInput).toHaveBeenCalled();
    expect(
      controller.rootStore.getSnapshot().interrupts.map((i) => i.id)
    ).toEqual([]);

    const replayed = inputRequestedEvent("resolved-replayed", {}, [], 2);
    const followOn = inputRequestedEvent(
      "brand-new-interrupt",
      { prompt: "Again?" },
      [],
      11
    );
    for (const event of [replayed, followOn]) {
      for (const listener of eventListeners) {
        listener(event);
      }
    }

    expect(
      controller.rootStore.getSnapshot().interrupts.map((i) => i.id)
    ).toEqual(["brand-new-interrupt"]);
    expect(controller.rootStore.getSnapshot().interrupt?.id).toBe(
      "brand-new-interrupt"
    );

    await controller.dispose();
  });

  describe("when a command reports applied_through_seq 0", () => {
    // The agent server answers HTTP commands from a fresh per-request
    // manager, so `meta.applied_through_seq` is 0 while the thread stream
    // replays the whole history with positive seqs. The barrier is found on
    // the stream instead: the `running` event of the command's run, whose
    // `synth:<run_id>:` id names it. The tape below follows a real reload:
    // rounds 1 and 2 resolved five interrupts, then round 3 starts.
    const input = (runId: string, id: string, seq: number): Event =>
      ({
        type: "event",
        event_id: `synth:${runId}:input||${id}`,
        seq,
        method: "input.requested",
        params: {
          namespace: [],
          timestamp: 0,
          data: { interrupt_id: id, payload: { prompt: id } },
        },
      }) as Event;
    const lifecycle = (runId: string, status: string, seq: number): Event =>
      ({
        type: "event",
        event_id: `synth:${runId}:lc||${status}`,
        seq,
        method: "lifecycle",
        params: { namespace: [], timestamp: 0, data: { event: status } },
      }) as Event;
    const historyBeforeReload = [
      lifecycle("run-1", "running", 1),
      input("run-1", "r1-a", 4),
      lifecycle("run-1", "interrupted", 5),
      input("run-1", "r1-b", 7),
      lifecycle("run-1-resume", "running", 9),
      lifecycle("run-1-resume", "completed", 11),
      lifecycle("run-2", "running", 12),
      input("run-2", "r2-a", 15),
      lifecycle("run-2", "interrupted", 16),
      input("run-2", "r2-b", 18),
      input("run-2", "r2-c", 20),
      // Resolving r2-a re-raises the two still-open ones under the resumed run.
      lifecycle("run-2-resume", "running", 21),
      input("run-2-resume", "r2-b", 24),
      lifecycle("run-2-resume", "interrupted", 25),
      input("run-2-resume", "r2-c", 27),
      lifecycle("run-2-final", "running", 29),
      lifecycle("run-2-final", "completed", 31),
    ];
    const round3 = [
      lifecycle("run-3", "running", 32),
      input("run-3", "r3-a", 35),
      lifecycle("run-3", "interrupted", 36),
      input("run-3", "r3-b", 38),
    ];

    function zeroBarrierFixture(options: {
      states: Array<Record<string, unknown>>;
      threadInterrupts?: unknown[];
      /** Hold `run.start`'s response until the test releases it. */
      holdRunStart?: boolean;
    }) {
      let releaseRunStart: (() => void) | undefined;
      const eventListeners = new Set<(event: Event) => void>();
      const emit = (...events: Event[]) => {
        for (const event of events) {
          for (const listener of eventListeners) listener(event);
        }
      };
      const ordering: ThreadStream["ordering"] = {};
      const thread = {
        subscribe: vi.fn(async () => makeNeverEndingSubscription()),
        onError: vi.fn(() => vi.fn()),
        onEvent: vi.fn((listener: (event: Event) => void) => {
          eventListeners.add(listener);
          return vi.fn(() => {
            eventListeners.delete(listener);
          });
        }),
        close: vi.fn(async () => undefined),
        interrupts: options.threadInterrupts ?? [],
        ordering,
        submitRun: vi.fn(async () => {
          if (options.holdRunStart) {
            await new Promise<void>((resolve) => {
              releaseRunStart = resolve;
            });
          }
          ordering.lastAppliedThroughSeq = 0;
          return { run_id: "run-3" };
        }),
        respondInput: vi.fn(async () => {
          ordering.lastAppliedThroughSeq = 0;
        }),
        startLifecycleWatcher: vi.fn(() => undefined),
      } as unknown as ThreadStream;
      let calls = 0;
      const getState = vi.fn(
        async () =>
          options.states[Math.min(calls++, options.states.length - 1)]
      );
      const client = { threads: { getState, stream: vi.fn(() => thread) } };
      const onCreated = vi.fn();
      const controller = new StreamController<State, unknown>({
        assistantId: "interrupt_test",
        client: client as never,
        threadId: "thread-reloaded",
        onCreated,
      });
      const ids = () =>
        controller.rootStore.getSnapshot().interrupts.map((i) => i.id);
      // Every id the store ever showed, so a brief flash fails the test too.
      const shown = new Set<string>();
      controller.rootStore.subscribe(() => {
        for (const id of ids()) if (id != null) shown.add(id);
      });
      return {
        controller,
        thread,
        onCreated,
        emit,
        ids,
        shown,
        releaseRunStart: () => releaseRunStart?.(),
        runStartHeld: () => releaseRunStart != null,
      };
    }

    const idle = { values: {}, next: [], tasks: [] };
    const pendingOn = (...ids: string[]) => ({
      values: {},
      next: ids.map(() => "ask"),
      tasks: ids.map((id) => ({ interrupts: [{ id, value: {} }] })),
    });
    const stale = ["r1-a", "r1-b", "r2-a", "r2-b", "r2-c"];

    it("drops interrupts replayed from earlier runs after submit", async () => {
      const { controller, onCreated, emit, ids, shown } = zeroBarrierFixture({
        states: [idle],
      });
      await controller.hydrationPromise;

      const submitPromise = controller.submit({ round: 3 } as never);
      await waitForExpectation(() => expect(onCreated).toHaveBeenCalled());

      // The reloaded page subscribes after run.start returns, so the whole
      // history replays ahead of the new run's events.
      emit(...historyBeforeReload, ...round3);
      expect(ids()).toEqual(["r3-a", "r3-b"]);
      for (const id of stale) expect(shown.has(id)).toBe(false);

      await controller.dispose();
      await submitPromise;
    });

    it("finds the barrier when the run pauses before run.start returns", async () => {
      // A thread the server may still be running (no `next`) keeps the
      // stream open across submit, so events can beat run.start's response.
      const fixture = zeroBarrierFixture({
        states: [{ values: {}, tasks: [] }],
        holdRunStart: true,
      });
      const { controller, onCreated, emit, ids, shown } = fixture;
      await controller.hydrationPromise;

      const submitPromise = controller.submit({ round: 3 } as never);
      await waitForExpectation(() => expect(fixture.runStartHeld()).toBe(true));

      // The whole replay and the new run's pause arrive while run.start is
      // still in flight; nothing can be classified until it names the run.
      emit(...historyBeforeReload, ...round3);
      expect(ids()).toEqual([]);

      fixture.releaseRunStart();
      await waitForExpectation(() => expect(onCreated).toHaveBeenCalled());
      expect(ids()).toEqual(["r3-a", "r3-b"]);
      for (const id of stale) expect(shown.has(id)).toBe(false);

      await controller.dispose();
      await submitPromise;
    });

    it("drops interrupts replayed from earlier runs after respond", async () => {
      const { controller, thread, emit, ids, shown } = zeroBarrierFixture({
        // The server lists `w` once the resumed run pauses.
        states: [pendingOn("x"), pendingOn("w")],
        threadInterrupts: [{ interruptId: "x", payload: {}, namespace: [] }],
      });
      await controller.hydrationPromise;
      expect(ids()).toEqual(["x"]);

      await controller.respondAll({ x: "yes" });
      expect(thread.respondInput).toHaveBeenCalled();
      expect(ids()).toEqual([]);
      shown.clear();

      emit(
        ...historyBeforeReload,
        lifecycle("run-x", "running", 32),
        input("run-x", "x", 34),
        lifecycle("run-x", "interrupted", 35),
        lifecycle("run-x-resume", "running", 37),
        input("run-x-resume", "w", 40),
        lifecycle("run-x-resume", "interrupted", 41)
      );
      expect(ids()).toEqual(["w"]);
      for (const id of [...stale, "x"]) expect(shown.has(id)).toBe(false);

      await controller.dispose();
    });

    it("ignores a lagging duplicate stream replaying older runs", async () => {
      const { controller, onCreated, emit, ids, shown } = zeroBarrierFixture({
        states: [idle],
      });
      await controller.hydrationPromise;

      const submitPromise = controller.submit({ round: 3 } as never);
      await waitForExpectation(() => expect(onCreated).toHaveBeenCalled());

      // The content pump and the lifecycle watcher replay the same tape;
      // one can still be in round 2 after the other reached round 3.
      emit(...historyBeforeReload, ...round3, ...historyBeforeReload);
      expect(ids()).toEqual(["r3-a", "r3-b"]);
      for (const id of stale) expect(shown.has(id)).toBe(false);

      await controller.dispose();
      await submitPromise;
    });

    it("keeps interrupts the resumed run re-raises", async () => {
      const { controller, emit, ids } = zeroBarrierFixture({
        states: [pendingOn("a", "b", "c"), pendingOn("b", "c")],
        threadInterrupts: ["a", "b", "c"].map((id) => ({
          interruptId: id,
          payload: {},
          namespace: [],
        })),
      });
      await controller.hydrationPromise;
      emit(
        lifecycle("run-p", "running", 1),
        input("run-p", "a", 2),
        input("run-p", "b", 3),
        input("run-p", "c", 4),
        lifecycle("run-p", "interrupted", 5)
      );
      expect(ids()).toEqual(["a", "b", "c"]);

      await controller.respondAll({ a: "yes" });
      emit(
        lifecycle("run-p-resume", "running", 6),
        input("run-p-resume", "b", 8),
        lifecycle("run-p-resume", "interrupted", 9),
        input("run-p-resume", "c", 10)
      );
      expect(ids()).toEqual(["b", "c"]);

      await controller.dispose();
    });

    it("stops holding interrupts when the submitted run never starts", async () => {
      // One-element list: `server[0]` is what getState returns right now.
      const server: Array<Record<string, unknown>> = [idle];
      const { controller, onCreated, emit, ids, shown } = zeroBarrierFixture({
        states: server,
      });
      await controller.hydrationPromise;

      const submitPromise = controller.submit({ round: 3 } as never);
      await waitForExpectation(() => expect(onCreated).toHaveBeenCalled());

      // run-3 was cancelled while queued, so its `running` never arrives.
      // The run it queued behind pauses on `q` instead.
      emit(
        ...historyBeforeReload,
        lifecycle("run-other", "running", 32),
        input("run-other", "q", 34),
        lifecycle("run-other", "interrupted", 35)
      );
      expect(ids()).toEqual([]);

      server[0] = pendingOn("q");
      await controller.stop({ cancel: false });
      await submitPromise;
      await waitForExpectation(() => expect(ids()).toEqual(["q"]));
      for (const id of stale) expect(shown.has(id)).toBe(false);

      await controller.dispose();
    });

    it("stops holding interrupts when the answered one is not on the tape", async () => {
      const server: Array<Record<string, unknown>> = [pendingOn("x")];
      const { controller, emit, ids, shown } = zeroBarrierFixture({
        states: server,
        threadInterrupts: [{ interruptId: "x", payload: {}, namespace: [] }],
      });
      await controller.hydrationPromise;

      await controller.respondAll({ x: "yes" });
      shown.clear();

      // The tape was trimmed: `x` was never requested on it, so the
      // resumed run cannot be told apart from any other.
      server[0] = pendingOn("w");
      emit(
        lifecycle("run-x-resume", "running", 37),
        input("run-x-resume", "w", 40),
        lifecycle("run-x-resume", "interrupted", 41)
      );
      await waitForExpectation(() => expect(ids()).toEqual(["w"]));

      // Interrupts after the resumed run are no longer held either.
      server[0] = pendingOn("w", "y");
      emit(
        lifecycle("run-y", "running", 42),
        input("run-y", "y", 44),
        lifecycle("run-y", "interrupted", 45)
      );
      await waitForExpectation(() => expect(ids()).toEqual(["w", "y"]));
      expect(shown.has("x")).toBe(false);

      await controller.dispose();
    });
  });

  it("hydrate without tasks does not wipe in-flight interrupt state", async () => {
    let onEvent: ((event: Event) => void) | undefined;
    const thread = {
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn((listener: (event: Event) => void) => {
        onEvent = listener;
        return vi.fn();
      }),
      close: vi.fn(async () => undefined),
      interrupts: [],
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        // Runtime that doesn't return tasks at all. The mirror block
        // must skip its setState and leave rootStore.interrupts
        // alone — and must not seed the allowlist (so future live
        // interrupts pass through).
        getState: vi.fn(async () => ({ values: {}, next: ["agent"] })),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State, unknown>({
      assistantId: "human-in-the-loop",
      client: client as never,
      threadId: "thread-no-tasks",
    });
    await controller.hydrationPromise;
    expect(onEvent).toBeDefined();

    // No tasks in response → allowlist stays null → a fresh live
    // interrupt event lands in rootStore.interrupts unmodified.
    onEvent?.(inputRequestedEvent("live-interrupt"));
    expect(
      controller.rootStore.getSnapshot().interrupts.map((i) => i.id)
    ).toEqual(["live-interrupt"]);

    await controller.dispose();
  });

  it("calls thread.startLifecycleWatcher() on hydrate of an existing thread", async () => {
    const startLifecycleWatcher = vi.fn(() => undefined);
    const thread = {
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn(() => vi.fn()),
      close: vi.fn(async () => undefined),
      interrupts: [],
      startLifecycleWatcher,
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({ values: {}, next: ["agent"] })),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State, unknown>({
      assistantId: "deep-agent",
      client: client as never,
      threadId: "thread-existing",
    });
    await controller.hydrationPromise;

    expect(startLifecycleWatcher).toHaveBeenCalledOnce();
    await controller.dispose();
  });

  it("does NOT open SSE pumps on hydrate of an idle (finished) thread", async () => {
    const startLifecycleWatcher = vi.fn(() => undefined);
    const subscribe = vi.fn(async () => makeNeverEndingSubscription());
    const onEvent = vi.fn(() => vi.fn());
    const thread = {
      subscribe,
      onEvent,
      close: vi.fn(async () => undefined),
      interrupts: [],
      startLifecycleWatcher,
    } as unknown as ThreadStream;
    const client = {
      threads: {
        // next:[] and no pending interrupts → finished → idle.
        getState: vi.fn(async () => ({ values: {}, next: [], tasks: [] })),
        getHistory: vi.fn(async () => []),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State, unknown>({
      assistantId: "deep-agent",
      client: client as never,
      threadId: "thread-finished",
    });
    await controller.hydrationPromise;

    // Cards are seeded from getState + getHistory; neither always-on
    // SSE pump should open for a finished thread.
    expect(subscribe).not.toHaveBeenCalled();
    expect(startLifecycleWatcher).not.toHaveBeenCalled();
    expect(onEvent).not.toHaveBeenCalled();
    await controller.dispose();
  });

  it("does NOT open SSE pumps on hydrate when the thread is missing (404)", async () => {
    // Externally-minted ids (URL / localStorage) 404 on getState until
    // the first submit's run.start creates the row. Opening
    // /stream/events before that create races the in-mem runtime and
    // strands the first run until idle reconnect.
    const startLifecycleWatcher = vi.fn(() => undefined);
    const subscribe = vi.fn(async () => makeNeverEndingSubscription());
    const stream = vi.fn(() => {
      throw new Error("threads.stream must not run for a missing thread");
    });
    const notFound = Object.assign(new Error("Thread not found"), {
      status: 404,
    });
    const client = {
      threads: {
        getState: vi.fn(async () => {
          throw notFound;
        }),
        stream,
      },
    };

    const controller = new StreamController<State, unknown>({
      assistantId: "deep-agent",
      client: client as never,
      threadId: "thread-not-yet-created",
    });
    await controller.hydrationPromise;

    expect(stream).not.toHaveBeenCalled();
    expect(subscribe).not.toHaveBeenCalled();
    expect(startLifecycleWatcher).not.toHaveBeenCalled();
    expect(controller.rootStore.getSnapshot().error).toBeUndefined();
    await controller.dispose();
  });

  it("brings up the content pump only after submitRun for a missing thread", async () => {
    const subscribe = vi.fn(async () => makeNeverEndingSubscription());
    const startLifecycleWatcher = vi.fn(() => undefined);
    let resolveSubmit!: (value: { run_id: string }) => void;
    const submitRun = vi.fn(
      () =>
        new Promise<{ run_id: string }>((resolve) => {
          resolveSubmit = resolve;
        })
    );
    const thread = {
      subscribe,
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn(() => vi.fn()),
      close: vi.fn(async () => undefined),
      interrupts: [],
      submitRun,
      startLifecycleWatcher,
    } as unknown as ThreadStream;
    const notFound = Object.assign(new Error("Thread not found"), {
      status: 404,
    });
    const client = {
      threads: {
        getState: vi.fn(async () => {
          throw notFound;
        }),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State>({
      assistantId: "deep-agent",
      client: client as never,
      threadId: "thread-not-yet-created",
    });
    await controller.hydrationPromise;
    expect(client.threads.stream).not.toHaveBeenCalled();
    expect(subscribe).not.toHaveBeenCalled();

    void controller.submit({ messages: [] });

    await waitForExpectation(() => {
      expect(submitRun).toHaveBeenCalled();
    });
    // Still deferred until the command response commits the thread.
    expect(subscribe).not.toHaveBeenCalled();

    resolveSubmit({ run_id: "run-1" });
    await waitForExpectation(() => {
      expect(subscribe).toHaveBeenCalled();
    });
    await controller.dispose();
  });

  it("revalidates a prior hydrate-404 so an externally created thread is observed", async () => {
    // open-swe: a 404 must not permanently skip getState via the
    // self-created early return — another client may create the id.
    const subscribe = vi.fn(async () => makeNeverEndingSubscription());
    const startLifecycleWatcher = vi.fn(() => undefined);
    const thread = {
      subscribe,
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn(() => vi.fn()),
      close: vi.fn(async () => undefined),
      interrupts: [],
      startLifecycleWatcher,
    } as unknown as ThreadStream;
    const notFound = Object.assign(new Error("Thread not found"), {
      status: 404,
    });
    let exists = false;
    const getState = vi.fn(async () => {
      if (!exists) throw notFound;
      return { values: { messages: [] }, next: ["agent"], tasks: [] };
    });
    const client = {
      threads: {
        getState,
        getHistory: vi.fn(async () => []),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State, unknown>({
      assistantId: "deep-agent",
      client: client as never,
      threadId: "thread-shared",
    });
    await controller.hydrationPromise;
    expect(client.threads.stream).not.toHaveBeenCalled();
    expect(getState).toHaveBeenCalledTimes(1);

    exists = true;
    await controller.hydrate("thread-shared");

    expect(getState).toHaveBeenCalledTimes(2);
    expect(client.threads.stream).toHaveBeenCalledOnce();
    expect(subscribe).toHaveBeenCalledOnce();
    expect(startLifecycleWatcher).toHaveBeenCalledOnce();
    await controller.dispose();
  });

  it("brings up the content pump on first submit() for an idle thread", async () => {
    const subscribe = vi.fn(async () => makeNeverEndingSubscription());
    const startLifecycleWatcher = vi.fn(() => undefined);
    const submitRun = vi.fn(async () => ({ run_id: "run-1" }));
    const thread = {
      subscribe,
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn(() => vi.fn()),
      close: vi.fn(async () => undefined),
      interrupts: [],
      submitRun,
      startLifecycleWatcher,
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({ values: {}, next: [], tasks: [] })),
        getHistory: vi.fn(async () => []),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State>({
      assistantId: "deep-agent",
      client: client as never,
      threadId: "thread-idle",
    });
    await controller.hydrationPromise;
    // Deferred at hydrate.
    expect(subscribe).not.toHaveBeenCalled();

    void controller.submit({ messages: [] });

    // The deferred content pump comes up once the dispatch lands.
    await waitForExpectation(() => {
      expect(thread.submitRun).toHaveBeenCalled();
      expect(subscribe).toHaveBeenCalled();
    });
    await controller.dispose();
  });

  it("does not re-stream seeded messages when the first submit replays an idle thread", async () => {
    // Open a finished thread (idle), seeded from getState with a complete
    // tail. On the first submit the deferred pump comes up and the
    // transport replays the finished run from seq=0 — including the
    // `messages` channel. That replay must NOT clobber the seeded tail by
    // re-streaming it from an empty start (the visible "messages replay").
    const rootSubscription = makePushableSubscription();
    const submitRun = vi.fn(async () => ({ run_id: "run-1" }));
    const thread = {
      subscribe: vi.fn(async () => rootSubscription),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn(() => vi.fn()),
      close: vi.fn(async () => undefined),
      interrupts: [],
      submitRun,
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const seededMessages = [
      { type: "human", content: "ship it", id: "human-1" },
      { type: "ai", id: "ai-1", content: "All done." },
    ];
    const client = {
      threads: {
        getState: vi.fn(async () => ({
          values: { messages: seededMessages },
          next: [],
          tasks: [],
          checkpoint: { checkpoint_id: "cp-latest" },
          metadata: { step: 5 },
        })),
        getHistory: vi.fn(async () => []),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State>({
      assistantId: "deep-agent",
      client: client as never,
      threadId: "thread-idle",
    });
    await controller.hydrationPromise;
    await waitForExpectation(() => {
      expect(controller.rootStore.getSnapshot().messages).toHaveLength(2);
    });

    void controller.submit({ messages: [] });
    await waitForExpectation(() => {
      expect(thread.submitRun).toHaveBeenCalled();
      expect(thread.subscribe).toHaveBeenCalled();
    });
    await rootSubscription.started;

    // seq=0 replay of the finished run re-streams ai-1 from an empty start.
    rootSubscription.push(messageStartEvent("ai-1", 1));
    rootSubscription.push(messageDeltaEvent(2, "A"));
    rootSubscription.push(messageDeltaEvent(3, "All do"));

    // Give the projection's macrotask flush time to (incorrectly) clobber.
    await new Promise((r) => setTimeout(r, 50));

    const messages = controller.rootStore.getSnapshot().messages;
    expect(messages.map((m) => (m as { id?: string }).id)).toEqual([
      "human-1",
      "ai-1",
    ]);
    expect((messages[1] as { text?: string }).text).toBe("All done.");

    await controller.dispose();
  });

  it("does not re-stream seeded messages on idle submit when getState omits metadata.step", async () => {
    // Same as above, but the idle thread's getState carries no
    // metadata.step (server/custom transport). The seal boundary is then
    // unknown, so the deferred pump's replayed `values` checkpoints —
    // which carry their own increasing steps — must NOT advance the
    // timeline past the seed and lift the seal mid-replay (the bug).
    const rootSubscription = makePushableSubscription();
    const submitRun = vi.fn(async () => ({ run_id: "run-1" }));
    const thread = {
      subscribe: vi.fn(async () => rootSubscription),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn(() => vi.fn()),
      close: vi.fn(async () => undefined),
      interrupts: [],
      submitRun,
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const seededMessages = [
      { type: "human", content: "ship it", id: "human-1" },
      { type: "ai", id: "ai-1", content: "All done." },
    ];
    const client = {
      threads: {
        getState: vi.fn(async () => ({
          values: { messages: seededMessages },
          next: [],
          tasks: [],
          checkpoint: { checkpoint_id: "cp-latest" },
          // No metadata.step — the seal boundary is unknown.
          metadata: {},
        })),
        getHistory: vi.fn(async () => []),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State>({
      assistantId: "deep-agent",
      client: client as never,
      threadId: "thread-idle-no-step",
    });
    await controller.hydrationPromise;
    await waitForExpectation(() => {
      expect(controller.rootStore.getSnapshot().messages).toHaveLength(2);
    });

    void controller.submit({ messages: [] });
    await waitForExpectation(() => {
      expect(thread.submitRun).toHaveBeenCalled();
      expect(thread.subscribe).toHaveBeenCalled();
    });
    await rootSubscription.started;

    // seq=0 replay of the finished run: its checkpoints carry increasing
    // steps that initialize and then advance the projection's high-water
    // mark. With an unknown seal boundary these must not lift the seal.
    rootSubscription.push(checkpointsEvent(1, 1));
    rootSubscription.push(valuesEvent(seededMessages, 2));
    rootSubscription.push(checkpointsEvent(2, 3));
    rootSubscription.push(valuesEvent(seededMessages, 4));

    // ...and the replayed `messages` channel re-streams ai-1 from empty.
    rootSubscription.push(messageStartEvent("ai-1", 5));
    rootSubscription.push(messageDeltaEvent(6, "A"));
    rootSubscription.push(messageDeltaEvent(7, "All do"));

    await new Promise((r) => setTimeout(r, 50));

    const messages = controller.rootStore.getSnapshot().messages;
    expect(messages.map((m) => (m as { id?: string }).id)).toEqual([
      "human-1",
      "ai-1",
    ]);
    expect((messages[1] as { text?: string }).text).toBe("All done.");

    await controller.dispose();
  });

  it("replaces the seeded branch with a fork whose checkpoints restart at a lower step", async () => {
    const rootSubscription = makePushableSubscription();
    const thread = {
      subscribe: vi.fn(async () => rootSubscription),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn(() => vi.fn()),
      close: vi.fn(async () => undefined),
      interrupts: [],
      submitRun: vi.fn(async () => ({ run_id: "run-fork" })),
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({
          values: {
            messages: [
              { type: "human", id: "human-1", content: "hi" },
              { type: "ai", id: "ai-1", content: "hello" },
            ],
          },
          next: [],
          tasks: [],
          checkpoint: { checkpoint_id: "cp-9" },
          metadata: { step: 9 },
        })),
        getHistory: vi.fn(async () => []),
        stream: vi.fn(() => thread),
      },
    };
    const controller = new StreamController<State>({
      assistantId: "agent",
      client: client as never,
      threadId: "thread-fork",
    });
    await controller.hydrationPromise;

    const edited = { type: "human", id: "human-edited", content: "hi again" };
    void controller.submit({ messages: [edited] }, { forkFrom: "cp-0" });
    await rootSubscription.started;
    rootSubscription.push(checkpointsEvent(1, 1, "cp-fork-1"));
    rootSubscription.push(valuesEvent([edited], 2));

    await waitForExpectation(() => {
      expect(
        controller.rootStore
          .getSnapshot()
          .messages.map((m) => (m as { id?: string }).id)
      ).toEqual(["human-edited"]);
    });

    await controller.dispose();
  });

  it("applies history replayed from before the hydrated checkpoint to root projections only, not the root store", async () => {
    const rootSubscription = makePushableSubscription();
    const thread = {
      subscribe: vi.fn(async () => rootSubscription),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn(() => vi.fn()),
      close: vi.fn(async () => undefined),
      interrupts: [],
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const seededMessages = [
      { type: "human", content: "hi", id: "human-1" },
      { type: "ai", content: "Hello there.", id: "ai-1" },
      { type: "human", content: "and now?", id: "human-2" },
    ];
    const checkpointCreatedAt = "2026-10-14T12:00:10.000Z";
    const client = {
      threads: {
        getState: vi.fn(async () => ({
          values: { messages: seededMessages },
          next: ["model"],
          tasks: [],
          checkpoint: { checkpoint_id: "cp-3" },
          metadata: { step: 3 },
          created_at: checkpointCreatedAt,
        })),
        getHistory: vi.fn(async () => []),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State>({
      assistantId: "agent",
      client: client as never,
      threadId: "thread-running",
    });
    const rootToolCalls = controller.registry.acquire(toolCallsProjection([]));
    await controller.hydrationPromise;
    await rootSubscription.started;

    const replayedAt = Date.parse(checkpointCreatedAt) - 5_000;
    const liveAt = Date.parse(checkpointCreatedAt) + 1_000;
    rootSubscription.push(at(valuesEvent([seededMessages[0]], 1), replayedAt));
    rootSubscription.push(at(messageStartEvent("ai-1", 2), replayedAt));
    rootSubscription.push(at(messageDeltaEvent(3, "Hel"), replayedAt));
    rootSubscription.push(at(toolStartedEvent("call-old", 4), replayedAt));
    rootSubscription.push(at(messageStartEvent("ai-2", 5), liveAt));
    rootSubscription.push(at(messageDeltaEvent(6, "Working on it"), liveAt));

    await waitForExpectation(() => {
      const messages = controller.rootStore.getSnapshot().messages;
      expect(messages.map((m) => (m as { id?: string }).id)).toEqual([
        "human-1",
        "ai-1",
        "human-2",
        "ai-2",
      ]);
      expect((messages[1] as { text?: string }).text).toBe("Hello there.");
      expect((messages[3] as { text?: string }).text).toBe("Working on it");
    });
    expect(controller.rootStore.getSnapshot().toolCalls).toEqual([]);
    expect(
      rootToolCalls.store.getSnapshot().map((toolCall) => toolCall.callId)
    ).toEqual(["call-old"]);

    rootToolCalls.release();
    await controller.dispose();
  });

  it("seeds root toolCalls with the calls of the hydrated messages that have a result", async () => {
    const rootSubscription = makePushableSubscription();
    const thread = {
      subscribe: vi.fn(async () => rootSubscription),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn(() => vi.fn()),
      close: vi.fn(async () => undefined),
      interrupts: [],
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const checkpointCreatedAt = "2026-10-14T12:00:10.000Z";
    const client = {
      threads: {
        getState: vi.fn(async () => ({
          values: {
            messages: [
              { type: "human", content: "time?", id: "human-0" },
              {
                type: "ai",
                content: "",
                id: "ai-0",
                tool_calls: [
                  {
                    id: "call-stopped",
                    name: "get_time",
                    args: {},
                    type: "tool_call",
                  },
                ],
              },
              { type: "human", content: "weather?", id: "human-1" },
              {
                type: "ai",
                content: "",
                id: "ai-1",
                tool_calls: [
                  {
                    id: "call-done",
                    name: "get_weather",
                    args: { city: "sf" },
                    type: "tool_call",
                  },
                  {
                    id: "call-failed",
                    name: "get_weather",
                    args: { city: "la" },
                    type: "tool_call",
                  },
                  {
                    id: "call-next",
                    name: "get_weather",
                    args: { city: "nyc" },
                    type: "tool_call",
                  },
                ],
              },
              {
                type: "tool",
                content: "sunny",
                id: "tool-1",
                tool_call_id: "call-done",
              },
              {
                type: "tool",
                content: "Error: no such city",
                id: "tool-2",
                tool_call_id: "call-failed",
                status: "error",
              },
            ],
          },
          next: ["tools"],
          tasks: [],
          checkpoint: { checkpoint_id: "cp-3" },
          metadata: { step: 3 },
          created_at: checkpointCreatedAt,
        })),
        getHistory: vi.fn(async () => []),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State>({
      assistantId: "agent",
      client: client as never,
      threadId: "thread-running",
    });
    await controller.hydrationPromise;

    const callStatuses = () =>
      controller.rootStore
        .getSnapshot()
        .toolCalls.map((toolCall) => `${toolCall.callId}:${toolCall.status}`);
    expect(callStatuses()).toEqual([
      "call-done:finished",
      "call-failed:error",
    ]);

    await rootSubscription.started;
    rootSubscription.push(
      at(
        toolStartedEvent("call-next", 1),
        Date.parse(checkpointCreatedAt) + 1_000
      )
    );
    await waitForExpectation(() => {
      expect(callStatuses()).toEqual([
        "call-done:finished",
        "call-failed:error",
        "call-next:running",
      ]);
    });

    await controller.dispose();
  });

  it("does not settle submit() on another run's replayed terminal", async () => {
    const rootSubscription = makePushableSubscription();
    const onCompleted = vi.fn();
    const thread = {
      subscribe: vi.fn(async () => rootSubscription),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn(() => vi.fn()),
      close: vi.fn(async () => undefined),
      interrupts: [],
      submitRun: vi.fn(async () => ({ run_id: "run-new" })),
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({
          values: { messages: [] },
          next: [],
          tasks: [],
        })),
        getHistory: vi.fn(async () => []),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State>({
      assistantId: "agent",
      client: client as never,
      threadId: "thread-idle",
      onCompleted,
    });
    await controller.hydrationPromise;

    let submitSettled = false;
    const submitted = controller.submit({ messages: [] }).then(() => {
      submitSettled = true;
    });
    await rootSubscription.started;
    rootSubscription.push(runLifecycleEvent("run-old", "running", 1));
    rootSubscription.push(runLifecycleEvent("run-old", "completed", 2));
    await new Promise((r) => setTimeout(r, 50));

    expect(submitSettled).toBe(false);
    expect(controller.rootStore.getSnapshot().isLoading).toBe(true);
    expect(onCompleted).not.toHaveBeenCalled();

    rootSubscription.push(runLifecycleEvent("run-new", "running", 3));
    rootSubscription.push(runLifecycleEvent("run-new", "completed", 4));
    await submitted;

    expect(controller.rootStore.getSnapshot().isLoading).toBe(false);
    await waitForExpectation(() => {
      expect(onCompleted).toHaveBeenCalledTimes(1);
    });
    expect(onCompleted).toHaveBeenCalledWith({
      runId: "run-new",
      reason: "success",
    });

    await controller.dispose();
  });

  it("settles submit() on its own run's terminal even when it arrives before run.start returns", async () => {
    const rootSubscription = makePushableSubscription();
    const onCompleted = vi.fn();
    let resolveRunStart!: (result: { run_id: string }) => void;
    const thread = {
      subscribe: vi.fn(async () => rootSubscription),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn(() => vi.fn()),
      close: vi.fn(async () => undefined),
      interrupts: [],
      submitRun: vi.fn(
        () =>
          new Promise<{ run_id: string }>((resolve) => {
            resolveRunStart = resolve;
          })
      ),
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({
          values: { messages: [] },
          next: ["model"],
          tasks: [],
        })),
        getHistory: vi.fn(async () => []),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State>({
      assistantId: "agent",
      client: client as never,
      threadId: "thread-running",
      onCompleted,
    });
    await controller.hydrationPromise;
    await rootSubscription.started;

    let submitSettled = false;
    const submitted = controller.submit({ messages: [] }).then(() => {
      submitSettled = true;
    });
    await waitForExpectation(() => {
      expect(thread.submitRun).toHaveBeenCalled();
    });
    rootSubscription.push(runLifecycleEvent("run-old", "completed", 1));
    rootSubscription.push(runLifecycleEvent("run-new", "running", 2));
    rootSubscription.push(runLifecycleEvent("run-new", "completed", 3));
    await new Promise((r) => setTimeout(r, 50));

    expect(submitSettled).toBe(false);

    resolveRunStart({ run_id: "run-new" });
    await submitted;

    await waitForExpectation(() => {
      expect(onCompleted).toHaveBeenCalledTimes(1);
    });
    expect(onCompleted).toHaveBeenCalledWith({
      runId: "run-new",
      reason: "success",
    });

    await controller.dispose();
  });

  it("settles submit() on a held terminal when run.start returns no run id", async () => {
    const rootSubscription = makePushableSubscription();
    let resolveRunStart!: (result: Record<string, unknown>) => void;
    const thread = {
      subscribe: vi.fn(async () => rootSubscription),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn(() => vi.fn()),
      close: vi.fn(async () => undefined),
      interrupts: [],
      submitRun: vi.fn(
        () =>
          new Promise<Record<string, unknown>>((resolve) => {
            resolveRunStart = resolve;
          })
      ),
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({
          values: { messages: [] },
          next: ["model"],
          tasks: [],
        })),
        getHistory: vi.fn(async () => []),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State>({
      assistantId: "agent",
      client: client as never,
      threadId: "thread-running",
    });
    await controller.hydrationPromise;
    await rootSubscription.started;

    const submitted = controller.submit({ messages: [] });
    await waitForExpectation(() => {
      expect(thread.submitRun).toHaveBeenCalled();
    });
    rootSubscription.push(runLifecycleEvent("run-new", "completed", 1));
    resolveRunStart({});

    await submitted;
    expect(controller.rootStore.getSnapshot().isLoading).toBe(false);

    await controller.dispose();
  });

  it("opens SSE pumps eagerly when getState omits `next` (unknown shape)", async () => {
    const startLifecycleWatcher = vi.fn(() => undefined);
    const subscribe = vi.fn(async () => makeNeverEndingSubscription());
    const thread = {
      subscribe,
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn(() => vi.fn()),
      close: vi.fn(async () => undefined),
      interrupts: [],
      startLifecycleWatcher,
    } as unknown as ThreadStream;
    const client = {
      threads: {
        // Custom/legacy server shape with no `next` array — must NOT be
        // mistaken for "finished", or an in-flight run goes unobserved.
        getState: vi.fn(async () => ({ values: {} })),
        getHistory: vi.fn(async () => []),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State, unknown>({
      assistantId: "deep-agent",
      client: client as never,
      threadId: "thread-no-next",
    });
    await controller.hydrationPromise;

    expect(startLifecycleWatcher).toHaveBeenCalledOnce();
    await waitForExpectation(() => {
      expect(subscribe).toHaveBeenCalled();
    });
    await controller.dispose();
  });

  it("opens the lifecycle watcher eagerly for an interrupted thread", async () => {
    const startLifecycleWatcher = vi.fn(() => undefined);
    const thread = {
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn(() => vi.fn()),
      close: vi.fn(async () => undefined),
      interrupts: [],
      startLifecycleWatcher,
    } as unknown as ThreadStream;
    const client = {
      threads: {
        // No next nodes, but a pending interrupt → active (a resume
        // will start a run that must be observed).
        getState: vi.fn(async () => ({
          values: {},
          next: [],
          tasks: [{ interrupts: [{ id: "int-1", value: {} }] }],
        })),
        getHistory: vi.fn(async () => []),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State, unknown>({
      assistantId: "human-in-the-loop",
      client: client as never,
      threadId: "thread-interrupted",
    });
    await controller.hydrationPromise;

    expect(startLifecycleWatcher).toHaveBeenCalledOnce();
    // Active only because of the parked interrupt — waiting on a human,
    // not mid-computation, so isLoading must not be seeded true.
    expect(controller.rootStore.getSnapshot().isLoading).toBe(false);
    await controller.dispose();
  });

  it("hydrate(null) clears messages even when teardown is blocked on a pending interrupt", async () => {
    // Regression: useStream reuses the controller and fire-and-forgets
    // hydrate(null) when threadId goes undefined. If the previous thread
    // is paused at an interrupt, the root pump is parked on
    // waitForResume() and #teardownThread() awaits that pump. The UI
    // snapshot must reset independently of that await — otherwise
    // threadId becomes null while messages keep the old conversation.
    let resumeTeardown!: () => void;
    const hungSubscription = {
      isPaused: true,
      waitForResume: () =>
        new Promise<void>((resolve) => {
          resumeTeardown = resolve;
        }),
      unsubscribe: vi.fn(async () => undefined),
      close: vi.fn(),
      [Symbol.asyncIterator]() {
        return {
          next: async (): Promise<IteratorResult<Event>> => ({
            done: true,
            value: undefined,
          }),
        };
      },
    };
    const thread = {
      subscribe: vi.fn(async () => hungSubscription),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn(() => vi.fn()),
      close: vi.fn(async () => undefined),
      interrupts: [],
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({
          values: {
            messages: [
              { type: "human", content: "old thread message", id: "h-1" },
            ],
          },
          next: [],
          tasks: [
            {
              interrupts: [
                { id: "int-1", value: { question: "approve?" } },
              ],
            },
          ],
        })),
        getHistory: vi.fn(async () => []),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State, unknown>({
      assistantId: "human-in-the-loop",
      client: client as never,
      threadId: "thread-interrupted",
    });
    await controller.hydrationPromise;
    await waitForExpectation(() => {
      expect(thread.subscribe).toHaveBeenCalled();
    });
    // Let the root pump park on waitForResume().
    await new Promise((resolve) => setTimeout(resolve, 0));

    const seeded = controller.rootStore.getSnapshot();
    expect(seeded.messages.map((message) => message.id)).toEqual(["h-1"]);
    expect(seeded.interrupts.map((interrupt) => interrupt.id)).toEqual([
      "int-1",
    ]);

    // Same as useStream: do not await hydrate().
    void controller.hydrate(null);

    await waitForExpectation(() => {
      const snapshot = controller.rootStore.getSnapshot();
      expect(snapshot.threadId).toBeNull();
      expect(snapshot.messages).toHaveLength(0);
      expect(snapshot.interrupts).toHaveLength(0);
      expect(snapshot.interrupt).toBeUndefined();
      expect(snapshot.isLoading).toBe(false);
      expect(snapshot.isThreadLoading).toBe(false);
    });

    resumeTeardown?.();
    await controller.dispose();
  });

  it("hydrate(null) ignores buffered root events drained after subscription close", async () => {
    // Regression for open-swe on #2691: SubscriptionHandle.close() leaves
    // queued events intact and the iterator drains them before observing
    // closed. An interrupted pump parked on waitForResume() therefore
    // still dispatches those events through #onRootEvent after hydrate()
    // has already cleared rootStore — unless the pump generation guard
    // drops them.
    let paused = true;
    let closed = false;
    const queue: Event[] = [];
    let resumeResolve: (() => void) | undefined;
    const hungSubscription = {
      get isPaused() {
        return paused;
      },
      waitForResume: () => {
        if (!paused) return Promise.resolve();
        return new Promise<void>((resolve) => {
          resumeResolve = resolve;
        });
      },
      unsubscribe: vi.fn(async () => undefined),
      close: vi.fn(() => {
        closed = true;
        paused = false;
        resumeResolve?.();
        resumeResolve = undefined;
      }),
      buffer(event: Event) {
        queue.push(event);
      },
      [Symbol.asyncIterator]() {
        return {
          next: async (): Promise<IteratorResult<Event>> => {
            // Mirror SubscriptionHandle: drain the queue even after close.
            if (queue.length > 0) {
              return { done: false, value: queue.shift()! };
            }
            if (closed || paused) {
              return { done: true, value: undefined };
            }
            return { done: true, value: undefined };
          },
        };
      },
    };
    const thread = {
      subscribe: vi.fn(async () => hungSubscription),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn(() => vi.fn()),
      close: vi.fn(async () => undefined),
      interrupts: [],
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({
          values: {
            messages: [
              { type: "human", content: "old thread message", id: "h-1" },
            ],
          },
          next: [],
          tasks: [
            {
              interrupts: [
                { id: "int-1", value: { question: "approve?" } },
              ],
            },
          ],
        })),
        getHistory: vi.fn(async () => []),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State, unknown>({
      assistantId: "human-in-the-loop",
      client: client as never,
      threadId: "thread-interrupted",
    });
    await controller.hydrationPromise;
    await waitForExpectation(() => {
      expect(thread.subscribe).toHaveBeenCalled();
    });
    // Let the root pump park on waitForResume().
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(controller.rootStore.getSnapshot().messages.map((m) => m.id)).toEqual(
      ["h-1"]
    );

    // Events buffered while paused — close() will drain these into the
    // pump after hydrate() has already reset the snapshot.
    hungSubscription.buffer(
      valuesEvent(
        [{ type: "human", content: "stale buffered message", id: "h-stale" }],
        99
      )
    );

    await controller.hydrate(null);

    const snapshot = controller.rootStore.getSnapshot();
    expect(snapshot.threadId).toBeNull();
    expect(snapshot.messages).toHaveLength(0);
    expect(snapshot.interrupts).toHaveLength(0);
    expect(hungSubscription.close).toHaveBeenCalled();

    await controller.dispose();
  });

  it("hydrate(null) clears subgraph discovery from the previous thread", async () => {
    let onEvent: ((event: Event) => void) | undefined;
    const thread = {
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn((listener: (event: Event) => void) => {
        onEvent = listener;
        return vi.fn();
      }),
      close: vi.fn(async () => undefined),
      interrupts: [],
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({ values: {}, next: ["agent"] })),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State, unknown>({
      assistantId: "graph-execution-cards",
      client: client as never,
      threadId: "thread-1",
    });
    await controller.hydrationPromise;
    expect(onEvent).toBeDefined();

    onEvent?.(namespacedLifecycleEvent(["classify:u1"], "started", 1));
    onEvent?.(
      namespacedLifecycleEvent(["classify:u1", "inner:u2"], "started", 2)
    );
    await waitForExpectation(() => {
      expect(controller.subgraphStore.getSnapshot().size).toBeGreaterThan(0);
    });

    await controller.hydrate(null);

    expect(controller.subgraphStore.getSnapshot().size).toBe(0);
    expect(controller.subgraphByNodeStore.getSnapshot().size).toBe(0);
    await controller.dispose();
  });

  it("does not call thread.startLifecycleWatcher() on hydrate when no threadId is bound", async () => {
    const startLifecycleWatcher = vi.fn(() => undefined);
    const thread = {
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn(() => vi.fn()),
      close: vi.fn(async () => undefined),
      interrupts: [],
      startLifecycleWatcher,
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({ values: {}, next: ["agent"] })),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State, unknown>({
      assistantId: "deep-agent",
      client: client as never,
      threadId: null,
    });
    await controller.hydrationPromise;

    // No thread bound → no lifecycle watcher attached yet. The
    // submit-path call inside `submitRun` is what kicks it for
    // self-created threads (covered by submit-coordinator tests).
    expect(startLifecycleWatcher).not.toHaveBeenCalled();
    await controller.dispose();
  });

  it("stop() cancels the active run on the server by default", async () => {
    let submitRunResolve!: (value: { run_id: string }) => void;
    const submitRunPromise = new Promise<{ run_id: string }>((resolve) => {
      submitRunResolve = resolve;
    });
    const onCreated = vi.fn();

    const thread = {
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn(() => vi.fn()),
      close: vi.fn(async () => undefined),
      interrupts: [],
      submitRun: vi.fn(() => submitRunPromise),
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const cancel = vi.fn(async () => undefined);
    const client = {
      threads: {
        getState: vi.fn(async () => ({ values: {}, next: ["agent"] })),
        stream: vi.fn(() => thread),
      },
      runs: { cancel },
    };

    const controller = new StreamController<State>({
      assistantId: "assistant",
      client: client as never,
      threadId: "thread-1",
      onCreated,
    });
    await controller.hydrationPromise;

    const submitPromise = controller.submit({ messages: [] });
    await waitForExpectation(() => {
      expect(thread.submitRun).toHaveBeenCalled();
    });

    submitRunResolve({ run_id: "run-abc" });
    await waitForExpectation(() => {
      expect(onCreated).toHaveBeenCalledWith({ runId: "run-abc" });
    });

    await controller.stop();
    expect(cancel).toHaveBeenCalledWith("thread-1", "run-abc");
    expect(controller.rootStore.getSnapshot().isLoading).toBe(false);

    await controller.dispose();
    await submitPromise.catch(() => undefined);
  });

  it("disconnect() does not call runs.cancel", async () => {
    let submitRunResolve!: (value: { run_id: string }) => void;
    const submitRunPromise = new Promise<{ run_id: string }>((resolve) => {
      submitRunResolve = resolve;
    });
    const onCreated = vi.fn();

    const thread = {
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn(() => vi.fn()),
      close: vi.fn(async () => undefined),
      interrupts: [],
      submitRun: vi.fn(() => submitRunPromise),
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const cancel = vi.fn(async () => undefined);
    const client = {
      threads: {
        getState: vi.fn(async () => ({ values: {}, next: ["agent"] })),
        stream: vi.fn(() => thread),
      },
      runs: { cancel },
    };

    const controller = new StreamController<State>({
      assistantId: "assistant",
      client: client as never,
      threadId: "thread-1",
      onCreated,
    });
    await controller.hydrationPromise;

    const submitPromise = controller.submit({ messages: [] });
    await waitForExpectation(() => {
      expect(thread.submitRun).toHaveBeenCalled();
    });

    submitRunResolve({ run_id: "run-abc" });
    await waitForExpectation(() => {
      expect(onCreated).toHaveBeenCalledWith({ runId: "run-abc" });
    });

    await controller.disconnect();
    expect(cancel).not.toHaveBeenCalled();
    expect(controller.rootStore.getSnapshot().isLoading).toBe(false);

    await controller.dispose();
    await submitPromise.catch(() => undefined);
  });

  it("respond() removes the targeted interrupt from rootStore", async () => {
    let onEvent: ((event: Event) => void) | undefined;
    const respondInput = vi.fn(async () => undefined);
    const thread = {
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn((listener: (event: Event) => void) => {
        onEvent = listener;
        return vi.fn();
      }),
      close: vi.fn(async () => undefined),
      interrupts: [
        {
          interruptId: "int-1",
          payload: { prompt: "Approve?" },
          namespace: [],
        },
      ],
      respondInput,
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({ values: {}, next: ["agent"] })),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State, { prompt: string }>({
      assistantId: "interrupt_graph",
      client: client as never,
      threadId: "thread-1",
    });
    await controller.hydrationPromise;
    expect(onEvent).toBeDefined();

    onEvent?.(inputRequestedEvent("int-1", { prompt: "Approve?" }));
    expect(
      controller.rootStore.getSnapshot().interrupts.map((i) => i.id)
    ).toEqual(["int-1"]);

    await controller.respond({ approved: true });
    expect(respondInput).toHaveBeenCalledWith({
      namespace: [],
      interrupt_id: "int-1",
      response: { approved: true },
    }, { strictResume: undefined });
    expect(
      controller.rootStore.getSnapshot().interrupts.map((i) => i.id)
    ).toEqual([]);
    expect(controller.rootStore.getSnapshot().interrupt).toBeUndefined();

    await controller.dispose();
  });

  it("respond() normalizes camelCase HITL edit decisions for Python servers", async () => {
    const respondInput = vi.fn(async () => undefined);
    const thread = {
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn(() => vi.fn()),
      close: vi.fn(async () => undefined),
      interrupts: [
        {
          interruptId: "int-hitl",
          payload: { action_requests: [] },
          namespace: [],
        },
      ],
      respondInput,
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({ values: {}, next: ["agent"] })),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State, unknown>({
      assistantId: "human-in-the-loop",
      client: client as never,
      threadId: "thread-1",
    });
    await controller.hydrationPromise;

    await controller.respond({
      decisions: [
        {
          type: "edit",
          editedAction: {
            name: "send_email",
            args: { to: "team@acme.com" },
          },
        },
      ],
    });

    expect(respondInput).toHaveBeenCalledWith({
      namespace: [],
      interrupt_id: "int-hitl",
      response: {
        decisions: [
          {
            type: "edit",
            editedAction: {
              name: "send_email",
              args: { to: "team@acme.com" },
            },
            edited_action: {
              name: "send_email",
              args: { to: "team@acme.com" },
            },
          },
        ],
      },
    }, { strictResume: undefined });

    await controller.dispose();
  });

  it("respond() removes only the targeted interrupt when several are pending", async () => {
    let onEvent: ((event: Event) => void) | undefined;
    const respondInput = vi.fn(async () => undefined);
    const thread = {
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn((listener: (event: Event) => void) => {
        onEvent = listener;
        return vi.fn();
      }),
      close: vi.fn(async () => undefined),
      interrupts: [
        {
          interruptId: "int-1",
          payload: { prompt: "First?" },
          namespace: [],
        },
        {
          interruptId: "int-2",
          payload: { prompt: "Second?" },
          namespace: [],
        },
      ],
      respondInput,
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({ values: {}, next: ["agent"] })),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State, { prompt: string }>({
      assistantId: "interrupt_graph",
      client: client as never,
      threadId: "thread-1",
    });
    await controller.hydrationPromise;
    expect(onEvent).toBeDefined();

    onEvent?.(inputRequestedEvent("int-1", { prompt: "First?" }));
    onEvent?.(inputRequestedEvent("int-2", { prompt: "Second?" }));
    expect(
      controller.rootStore.getSnapshot().interrupts.map((i) => i.id)
    ).toEqual(["int-1", "int-2"]);

    await controller.respond({ approved: true }, { interruptId: "int-1" });
    expect(
      controller.rootStore.getSnapshot().interrupts.map((i) => i.id)
    ).toEqual(["int-2"]);
    expect(controller.rootStore.getSnapshot().interrupt?.id).toBe("int-2");

    await controller.dispose();
  });

  it("re-surfaces still-pending interrupts after sequential respond if the server re-emits them", async () => {
    // User report: sequential respond of parallel interrupts clears
    // stream.interrupts client-side, but the server still has them
    // pending. A follow-up submit() is then auto-converted to
    // Command(resume=input) and fails with "must specify the interrupt
    // id when resuming". If the server re-emits the still-pending
    // input.requested events (or they arrive via the lifecycle
    // watcher), the client must not permanently suppress them via
    // #resolvedInterrupts.
    const eventListeners = new Set<(event: Event) => void>();
    const ordering: ThreadStream["ordering"] = {};
    const respondInput = vi.fn(async () => {
      ordering.lastAppliedThroughSeq = 10;
    });
    const thread = {
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn((listener: (event: Event) => void) => {
        eventListeners.add(listener);
        return vi.fn(() => {
          eventListeners.delete(listener);
        });
      }),
      close: vi.fn(async () => undefined),
      ordering,
      interrupts: [
        {
          interruptId: "int-1",
          payload: { prompt: "First?" },
          namespace: [],
        },
        {
          interruptId: "int-2",
          payload: { prompt: "Second?" },
          namespace: [],
        },
      ],
      respondInput,
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({
          values: {},
          next: ["review"],
          tasks: [
            {
              interrupts: [
                { id: "int-1", value: { prompt: "First?" } },
                { id: "int-2", value: { prompt: "Second?" } },
              ],
            },
          ],
        })),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State, { prompt: string }>({
      assistantId: "interrupt_graph",
      client: client as never,
      threadId: "thread-multi-stale",
    });
    await controller.hydrationPromise;

    const emit = (event: Event) => {
      for (const listener of eventListeners) listener(event);
    };
    emit(inputRequestedEvent("int-1", { prompt: "First?" }, [], 1));
    emit(inputRequestedEvent("int-2", { prompt: "Second?" }, [], 2));
    expect(
      controller.rootStore.getSnapshot().interrupts.map((i) => i.id)
    ).toEqual(["int-1", "int-2"]);

    // Sequential resume — client marks each resolved. Server (in the
    // user report) still has both pending.
    await controller.respond({ approved: true }, { interruptId: "int-1" });
    await controller.respond({ approved: false }, { interruptId: "int-2" });
    expect(
      controller.rootStore.getSnapshot().interrupts.map((i) => i.id)
    ).toEqual([]);

    // Server re-emits the still-pending interrupts as live events on
    // the resumed run (seq above the respond barrier).
    emit(inputRequestedEvent("int-1", { prompt: "First?" }, [], 11));
    emit(inputRequestedEvent("int-2", { prompt: "Second?" }, [], 12));

    expect(
      controller.rootStore.getSnapshot().interrupts.map((i) => i.id)
    ).toEqual(["int-1", "int-2"]);

    await controller.dispose();
  });

  it("does not restore consumed interrupts from stale state after resume settles", async () => {
    // A checkpoint can retain the original interrupt batch after the
    // corresponding responses were accepted. Reconcile must preserve
    // the local consumed-interrupt tombstones.
    const eventListeners = new Set<(event: Event) => void>();
    const ordering: ThreadStream["ordering"] = {};
    let respondCount = 0;
    const respondInput = vi.fn(async () => {
      respondCount += 1;
      ordering.lastAppliedThroughSeq = 10 + respondCount;
    });
    const getState = vi
      .fn()
      .mockResolvedValueOnce({
        values: {},
        next: ["review"],
        tasks: [
          {
            interrupts: [
              { id: "int-1", value: { prompt: "First?" } },
              { id: "int-2", value: { prompt: "Second?" } },
            ],
          },
        ],
      })
      .mockResolvedValue({
        values: {},
        next: ["review"],
        // Server returns the original checkpoint batch despite both responses.
        tasks: [
          {
            interrupts: [
              { id: "int-1", value: { prompt: "First?" } },
              { id: "int-2", value: { prompt: "Second?" } },
            ],
          },
        ],
      });
    const thread = {
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn((listener: (event: Event) => void) => {
        eventListeners.add(listener);
        return vi.fn(() => {
          eventListeners.delete(listener);
        });
      }),
      close: vi.fn(async () => undefined),
      ordering,
      interrupts: [
        {
          interruptId: "int-1",
          payload: { prompt: "First?" },
          namespace: [],
        },
        {
          interruptId: "int-2",
          payload: { prompt: "Second?" },
          namespace: [],
        },
      ],
      respondInput,
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState,
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State, { prompt: string }>({
      assistantId: "interrupt_graph",
      client: client as never,
      threadId: "thread-multi-reconcile",
    });
    await controller.hydrationPromise;

    const emit = (event: Event) => {
      for (const listener of eventListeners) listener(event);
    };
    emit(inputRequestedEvent("int-1", { prompt: "First?" }, [], 1));
    emit(inputRequestedEvent("int-2", { prompt: "Second?" }, [], 2));

    await controller.respond({ approved: true }, { interruptId: "int-1" });
    await controller.respond({ approved: false }, { interruptId: "int-2" });
    expect(
      controller.rootStore.getSnapshot().interrupts.map((i) => i.id)
    ).toEqual([]);

    emit(lifecycleEvent("running", 20));
    emit(lifecycleEvent("interrupted", 21));

    await waitForExpectation(() => {
      expect(getState.mock.calls.length).toBeGreaterThan(1);
    });
    expect(
      controller.rootStore.getSnapshot().interrupts.map((i) => i.id)
    ).toEqual([]);

    await controller.dispose();
  });

  it("keeps a consumed interrupt hidden when reconcile returns the original batch", async () => {
    const eventListeners = new Set<(event: Event) => void>();
    const ordering: ThreadStream["ordering"] = {};
    const threadInterrupts = [
      {
        interruptId: "int-1",
        payload: { prompt: "First?" },
        namespace: [],
      },
      {
        interruptId: "int-2",
        payload: { prompt: "Second?" },
        namespace: [],
      },
    ];
    const respondInput = vi.fn(async () => {
      ordering.lastAppliedThroughSeq = 10;
      threadInterrupts.splice(
        threadInterrupts.findIndex(
          (interrupt) => interrupt.interruptId === "int-1"
        ),
        1
      );
    });
    const interruptTasks = [
      {
        interrupts: [
          { id: "int-1", value: { prompt: "First?" } },
          { id: "int-2", value: { prompt: "Second?" } },
        ],
      },
    ];
    const getState = vi.fn(async () => ({
      values: {},
      next: ["review"],
      tasks: interruptTasks,
    }));
    const thread = {
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn((listener: (event: Event) => void) => {
        eventListeners.add(listener);
        return vi.fn(() => {
          eventListeners.delete(listener);
        });
      }),
      close: vi.fn(async () => undefined),
      ordering,
      interrupts: threadInterrupts,
      respondInput,
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState,
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State, { prompt: string }>({
      assistantId: "interrupt_graph",
      client: client as never,
      threadId: "thread-consumed-reconcile",
    });
    await controller.hydrationPromise;

    const emit = (event: Event) => {
      for (const listener of eventListeners) listener(event);
    };
    emit(inputRequestedEvent("int-1", { prompt: "First?" }, [], 1));
    emit(inputRequestedEvent("int-2", { prompt: "Second?" }, [], 2));

    await controller.respond({ approved: true }, { interruptId: "int-1" });
    expect(
      controller.rootStore.getSnapshot().interrupts.map((i) => i.id)
    ).toEqual(["int-2"]);

    emit(lifecycleEvent("running", 11));
    emit(lifecycleEvent("interrupted", 12));

    await waitForExpectation(() => {
      expect(getState.mock.calls.length).toBeGreaterThan(1);
    });
    expect(
      controller.rootStore.getSnapshot().interrupts.map((i) => i.id)
    ).toEqual(["int-2"]);

    await controller.dispose();
  });

  it("reconciles pending interrupts via transport.getState when present", async () => {
    const eventListeners = new Set<(event: Event) => void>();
    const ordering: ThreadStream["ordering"] = {};
    const respondInput = vi.fn(async () => {
      ordering.lastAppliedThroughSeq = 10;
    });
    const transportGetState = vi
      .fn()
      .mockResolvedValueOnce({
        values: {},
        next: ["review"],
        tasks: [
          {
            interrupts: [
              { id: "int-1", value: { prompt: "First?" } },
              { id: "int-2", value: { prompt: "Second?" } },
            ],
          },
        ],
      })
      .mockResolvedValue({
        values: {},
        next: ["review"],
        tasks: [
          {
            interrupts: [{ id: "int-2", value: { prompt: "Second?" } }],
          },
        ],
      });
    const clientGetState = vi.fn(async () => {
      throw new Error("client getState should not run during reconcile");
    });
    const thread = {
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn((listener: (event: Event) => void) => {
        eventListeners.add(listener);
        return vi.fn(() => {
          eventListeners.delete(listener);
        });
      }),
      close: vi.fn(async () => undefined),
      ordering,
      interrupts: [
        {
          interruptId: "int-1",
          payload: { prompt: "First?" },
          namespace: [],
        },
        {
          interruptId: "int-2",
          payload: { prompt: "Second?" },
          namespace: [],
        },
      ],
      respondInput,
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: clientGetState,
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State, { prompt: string }>({
      assistantId: "custom-backend",
      client: client as never,
      threadId: "thread-transport-reconcile",
      transport: { getState: transportGetState } as never,
    });
    await controller.hydrationPromise;

    const emit = (event: Event) => {
      for (const listener of eventListeners) listener(event);
    };
    emit(inputRequestedEvent("int-1", { prompt: "First?" }, [], 1));
    emit(inputRequestedEvent("int-2", { prompt: "Second?" }, [], 2));

    await controller.respond({ approved: true }, { interruptId: "int-1" });
    expect(
      controller.rootStore.getSnapshot().interrupts.map((i) => i.id)
    ).toEqual(["int-2"]);

    emit(lifecycleEvent("running", 11));
    emit(lifecycleEvent("interrupted", 12));

    await waitForExpectation(() => {
      expect(transportGetState.mock.calls.length).toBeGreaterThan(1);
    });
    expect(clientGetState).not.toHaveBeenCalled();
    expect(
      controller.rootStore.getSnapshot().interrupts.map((i) => i.id)
    ).toEqual(["int-2"]);

    await controller.dispose();
  });

  it("drops a stale post-resume interrupt reconcile after thread swap", async () => {
    const eventListeners = new Set<(event: Event) => void>();
    const ordering: ThreadStream["ordering"] = {};
    const respondInput = vi.fn(async () => {
      ordering.lastAppliedThroughSeq = 10;
    });
    let resolveReconcileGetState!: (value: unknown) => void;
    const getState = vi
      .fn()
      .mockResolvedValueOnce({
        values: {},
        next: ["review"],
        tasks: [
          {
            interrupts: [
              { id: "int-1", value: { prompt: "First?" } },
              { id: "int-2", value: { prompt: "Second?" } },
            ],
          },
        ],
      })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveReconcileGetState = resolve;
          })
      )
      .mockResolvedValue({
        values: { messages: [{ type: "human", content: "other thread" }] },
        next: [],
        tasks: [],
      });
    const thread = {
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn((listener: (event: Event) => void) => {
        eventListeners.add(listener);
        return vi.fn(() => {
          eventListeners.delete(listener);
        });
      }),
      close: vi.fn(async () => undefined),
      ordering,
      interrupts: [
        {
          interruptId: "int-1",
          payload: { prompt: "First?" },
          namespace: [],
        },
        {
          interruptId: "int-2",
          payload: { prompt: "Second?" },
          namespace: [],
        },
      ],
      respondInput,
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const otherThread = {
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn(() => vi.fn()),
      close: vi.fn(async () => undefined),
      interrupts: [],
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState,
        stream: vi.fn((id: string) =>
          id === "thread-other" ? otherThread : thread
        ),
      },
    };

    const controller = new StreamController<State, { prompt: string }>({
      assistantId: "interrupt_graph",
      client: client as never,
      threadId: "thread-stale-reconcile",
    });
    await controller.hydrationPromise;

    const emit = (event: Event) => {
      for (const listener of eventListeners) listener(event);
    };
    emit(inputRequestedEvent("int-1", { prompt: "First?" }, [], 1));
    emit(inputRequestedEvent("int-2", { prompt: "Second?" }, [], 2));

    await controller.respond({ approved: true }, { interruptId: "int-1" });
    await controller.respond({ approved: false }, { interruptId: "int-2" });
    expect(
      controller.rootStore.getSnapshot().interrupts.map((i) => i.id)
    ).toEqual([]);

    emit(lifecycleEvent("running", 20));
    emit(lifecycleEvent("interrupted", 21));

    await waitForExpectation(() => {
      expect(resolveReconcileGetState).toBeDefined();
    });

    await controller.hydrate("thread-other");
    resolveReconcileGetState({
      values: {},
      next: ["review"],
      tasks: [
        {
          interrupts: [
            { id: "int-1", value: { prompt: "First?" } },
            { id: "int-2", value: { prompt: "Second?" } },
          ],
        },
      ],
    });

    // Give the abandoned reconcile a tick; it must not overwrite the
    // new thread's empty interrupt list with the old thread's tasks.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(
      controller.rootStore.getSnapshot().interrupts.map((i) => i.id)
    ).toEqual([]);
    expect(controller.rootStore.getSnapshot().threadId).toBe("thread-other");

    await controller.dispose();
  });

  it("respond() resolves namespace from thread.interrupts when only interruptId is provided", async () => {
    const respondInput = vi.fn(async () => undefined);
    const nestedNamespace = ["subgraph:child", "tools:tc-1"];
    const thread = {
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn(() => vi.fn()),
      close: vi.fn(async () => undefined),
      interrupts: [
        {
          interruptId: "int-nested",
          payload: { prompt: "Approve nested?" },
          namespace: nestedNamespace,
        },
      ],
      respondInput,
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({ values: {}, next: ["agent"] })),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State, { prompt: string }>({
      assistantId: "interrupt_graph",
      client: client as never,
      threadId: "thread-1",
    });
    await controller.hydrationPromise;

    await controller.respond(
      { approved: true },
      { interruptId: "int-nested" }
    );
    expect(respondInput).toHaveBeenCalledWith({
      namespace: nestedNamespace,
      interrupt_id: "int-nested",
      response: { approved: true },
      config: undefined,
      metadata: undefined,
    }, { strictResume: undefined });

    await controller.dispose();
  });

  it("respond() keeps an explicit namespace over the thread.interrupts lookup", async () => {
    const respondInput = vi.fn(async () => undefined);
    const thread = {
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn(() => vi.fn()),
      close: vi.fn(async () => undefined),
      interrupts: [
        {
          interruptId: "int-nested",
          payload: { prompt: "Approve nested?" },
          namespace: ["subgraph:child"],
        },
      ],
      respondInput,
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({ values: {}, next: ["agent"] })),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State, { prompt: string }>({
      assistantId: "interrupt_graph",
      client: client as never,
      threadId: "thread-1",
    });
    await controller.hydrationPromise;

    await controller.respond(
      { approved: true },
      { interruptId: "int-nested", namespace: ["custom:override"] }
    );
    expect(respondInput).toHaveBeenCalledWith({
      namespace: ["custom:override"],
      interrupt_id: "int-nested",
      response: { approved: true },
      config: undefined,
      metadata: undefined,
    }, { strictResume: undefined });

    await controller.dispose();
  });

  it("respond() falls back to root namespace when interruptId is unknown", async () => {
    const respondInput = vi.fn(async () => undefined);
    const thread = {
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn(() => vi.fn()),
      close: vi.fn(async () => undefined),
      interrupts: [
        {
          interruptId: "int-other",
          payload: { prompt: "Other?" },
          namespace: ["subgraph:child"],
        },
      ],
      respondInput,
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({ values: {}, next: ["agent"] })),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State, { prompt: string }>({
      assistantId: "interrupt_graph",
      client: client as never,
      threadId: "thread-1",
    });
    await controller.hydrationPromise;

    await controller.respond(
      { approved: true },
      { interruptId: "int-missing" }
    );
    expect(respondInput).toHaveBeenCalledWith({
      namespace: [],
      interrupt_id: "int-missing",
      response: { approved: true },
      config: undefined,
      metadata: undefined,
    }, { strictResume: undefined });

    await controller.dispose();
  });

  it("respondAll() resumes several interrupts at once with distinct payloads", async () => {
    let onEvent: ((event: Event) => void) | undefined;
    const respondInput = vi.fn(async () => undefined);
    const thread = {
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn((listener: (event: Event) => void) => {
        onEvent = listener;
        return vi.fn();
      }),
      close: vi.fn(async () => undefined),
      interrupts: [
        { interruptId: "int-1", payload: { prompt: "First?" }, namespace: [] },
        { interruptId: "int-2", payload: { prompt: "Second?" }, namespace: [] },
      ],
      respondInput,
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({ values: {}, next: ["agent"] })),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State, { prompt: string }>({
      assistantId: "interrupt_graph",
      client: client as never,
      threadId: "thread-1",
    });
    await controller.hydrationPromise;
    onEvent?.(inputRequestedEvent("int-1", { prompt: "First?" }));
    onEvent?.(inputRequestedEvent("int-2", { prompt: "Second?" }));

    await controller.respondAll({
      "int-1": { approved: true },
      "int-2": { approved: false },
    });

    expect(respondInput).toHaveBeenCalledTimes(1);
    expect(respondInput).toHaveBeenCalledWith({
      responses: [
        { interrupt_id: "int-1", response: { approved: true }, namespace: [] },
        { interrupt_id: "int-2", response: { approved: false }, namespace: [] },
      ],
      config: undefined,
      metadata: undefined,
    }, { strictResume: undefined });
    expect(
      controller.rootStore.getSnapshot().interrupts.map((i) => i.id)
    ).toEqual([]);
    expect(controller.rootStore.getSnapshot().interrupt).toBeUndefined();

    await controller.dispose();
  });

  it("respond() forwards config and metadata to respondInput", async () => {
    let onEvent: ((event: Event) => void) | undefined;
    const respondInput = vi.fn(async () => undefined);
    const thread = {
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn((listener: (event: Event) => void) => {
        onEvent = listener;
        return vi.fn();
      }),
      close: vi.fn(async () => undefined),
      interrupts: [
        {
          interruptId: "int-1",
          payload: { prompt: "Approve?" },
          namespace: [],
        },
      ],
      respondInput,
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({ values: {}, next: ["agent"] })),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State, { prompt: string }>({
      assistantId: "interrupt_graph",
      client: client as never,
      threadId: "thread-1",
    });
    await controller.hydrationPromise;
    onEvent?.(inputRequestedEvent("int-1", { prompt: "Approve?" }));

    await controller.respond({ approved: true }, {
      config: { configurable: { model: "gpt-4o" } },
      metadata: { source: "ui" },
    });
    expect(respondInput).toHaveBeenCalledWith({
      namespace: [],
      interrupt_id: "int-1",
      response: { approved: true },
      config: { configurable: { model: "gpt-4o" } },
      metadata: { source: "ui" },
    }, { strictResume: undefined });

    await controller.dispose();
  });

  it("respond() forwards update and goto on the same input.respond as the resume", async () => {
    let onEvent: ((event: Event) => void) | undefined;
    const respondInput = vi.fn(async () => undefined);
    const thread = {
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn((listener: (event: Event) => void) => {
        onEvent = listener;
        return vi.fn();
      }),
      close: vi.fn(async () => undefined),
      interrupts: [
        { interruptId: "int-1", payload: { prompt: "Approve?" }, namespace: [] },
      ],
      respondInput,
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({ values: {}, next: ["agent"] })),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State, { prompt: string }>({
      assistantId: "interrupt_graph",
      client: client as never,
      threadId: "thread-1",
    });
    await controller.hydrationPromise;
    onEvent?.(inputRequestedEvent("int-1", { prompt: "Approve?" }));

    await controller.respond(
      { approved: true },
      {
        update: { messages: [{ type: "ai", content: "Approved." }] },
        goto: "next_node",
      }
    );
    // update / goto ride the SAME input.respond as the resume so the server
    // folds them into one Command(resume, update, goto) — single checkpoint.
    // The update is also applied optimistically (like submit()), so the
    // id-less message is dispatched with a minted id the server echoes back —
    // that's what lets the optimistic copy reconcile in place (no flicker).
    expect(respondInput).toHaveBeenCalledWith({
      namespace: [],
      interrupt_id: "int-1",
      response: { approved: true },
      update: {
        messages: [expect.objectContaining({ type: "ai", content: "Approved." })],
      },
      goto: "next_node",
      config: undefined,
      metadata: undefined,
    }, { strictResume: undefined });
    const sentUpdate = (
      (respondInput.mock.calls[0] as unknown[])[0] as {
        update: { messages: Array<Record<string, unknown>> };
      }
    ).update;
    expect(typeof sentUpdate.messages[0].id).toBe("string");

    await controller.dispose();
  });

  it("respond() omits update/goto when not provided", async () => {
    let onEvent: ((event: Event) => void) | undefined;
    const respondInput = vi.fn(async () => undefined);
    const thread = {
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn((listener: (event: Event) => void) => {
        onEvent = listener;
        return vi.fn();
      }),
      close: vi.fn(async () => undefined),
      interrupts: [
        { interruptId: "int-1", payload: { prompt: "Approve?" }, namespace: [] },
      ],
      respondInput,
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({ values: {}, next: ["agent"] })),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State, { prompt: string }>({
      assistantId: "interrupt_graph",
      client: client as never,
      threadId: "thread-1",
    });
    await controller.hydrationPromise;
    onEvent?.(inputRequestedEvent("int-1", { prompt: "Approve?" }));

    await controller.respond({ approved: true });
    const sent = (respondInput.mock.calls[0] as unknown[])[0] as Record<
      string,
      unknown
    >;
    expect(sent).not.toHaveProperty("update");
    expect(sent).not.toHaveProperty("goto");

    await controller.dispose();
  });

  it("respond() serializes BaseMessage instances in update.messages to dicts", async () => {
    let onEvent: ((event: Event) => void) | undefined;
    const respondInput = vi.fn(async () => undefined);
    const thread = {
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn((listener: (event: Event) => void) => {
        onEvent = listener;
        return vi.fn();
      }),
      close: vi.fn(async () => undefined),
      interrupts: [
        { interruptId: "int-1", payload: { prompt: "Approve?" }, namespace: [] },
      ],
      respondInput,
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({ values: {}, next: ["agent"] })),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State, { prompt: string }>({
      assistantId: "interrupt_graph",
      client: client as never,
      threadId: "thread-1",
    });
    await controller.hydrationPromise;
    onEvent?.(inputRequestedEvent("int-1", { prompt: "Approve?" }));

    await controller.respond(
      { approved: true },
      { update: { messages: [new AIMessage("Approved by reviewer.")] } }
    );

    // The BaseMessage instance must arrive as a plain `{ type, content }`
    // dict — its default JSON form is the `lc`-constructor envelope the
    // server's `add_messages` reducer would not coerce.
    const sent = (respondInput.mock.calls[0] as unknown[])[0] as {
      update: { messages: Array<Record<string, unknown>> };
    };
    expect(sent.update.messages[0]).toMatchObject({
      type: "ai",
      content: "Approved by reviewer.",
    });
    expect(sent.update.messages[0]).not.toHaveProperty("lc");
    expect(sent.update.messages[0]).not.toHaveProperty("kwargs");

    await controller.dispose();
  });

  it("respond() applies update.messages optimistically before the server echo", async () => {
    let onEvent: ((event: Event) => void) | undefined;
    const respondInput = vi.fn(async () => undefined);
    const thread = {
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn((listener: (event: Event) => void) => {
        onEvent = listener;
        return vi.fn();
      }),
      close: vi.fn(async () => undefined),
      interrupts: [
        { interruptId: "int-1", payload: { prompt: "Approve?" }, namespace: [] },
      ],
      respondInput,
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({ values: {}, next: ["agent"] })),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State, { prompt: string }>({
      assistantId: "interrupt_graph",
      client: client as never,
      threadId: "thread-1",
    });
    await controller.hydrationPromise;
    onEvent?.(inputRequestedEvent("int-1", { prompt: "Approve?" }));

    // The card pushed via `update` must paint immediately — the interrupt is
    // cleared the instant `respond()` dispatches, and the server only echoes
    // the message back a round-trip later. Without the optimistic apply the
    // card would vanish in that gap (the flicker this guards against). The
    // mock `respondInput` never streams a `values` echo, so any message in the
    // projection here came purely from the optimistic apply.
    //
    // The optimistic write commits *synchronously* inside `respond()` (before
    // its first await), so the snapshot already carries the card without
    // draining a macrotask. That synchronous commit is what lets a framework
    // render the card in the *same* commit as any local state the caller flips
    // alongside it (e.g. a HITL form hiding its inputs) — no one-tick blink.
    const pending = controller.respond(
      { approved: true },
      { update: { messages: [{ type: "ai", content: "Pushed card." }] } }
    );

    const messages = controller.rootStore.getSnapshot().messages;
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ content: "Pushed card." });

    await pending;
    // It carries the same minted id that was dispatched, so the server echo
    // reconciles in place instead of appending a duplicate.
    const dispatched = (
      (respondInput.mock.calls[0] as unknown[])[0] as {
        update: { messages: Array<{ id?: string }> };
      }
    ).update.messages[0];
    expect((messages[0] as { id?: string }).id).toBe(dispatched.id);

    await controller.dispose();
  });

  it("respondAll() forwards run-level update and goto for the batched resume", async () => {
    let onEvent: ((event: Event) => void) | undefined;
    const respondInput = vi.fn(async () => undefined);
    const thread = {
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn((listener: (event: Event) => void) => {
        onEvent = listener;
        return vi.fn();
      }),
      close: vi.fn(async () => undefined),
      interrupts: [
        { interruptId: "int-1", payload: { prompt: "First?" }, namespace: [] },
        { interruptId: "int-2", payload: { prompt: "Second?" }, namespace: [] },
      ],
      respondInput,
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({ values: {}, next: ["agent"] })),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State, { prompt: string }>({
      assistantId: "interrupt_graph",
      client: client as never,
      threadId: "thread-1",
    });
    await controller.hydrationPromise;
    onEvent?.(inputRequestedEvent("int-1", { prompt: "First?" }));
    onEvent?.(inputRequestedEvent("int-2", { prompt: "Second?" }));

    await controller.respondAll(
      {
        "int-1": { approved: true },
        "int-2": { approved: false },
      },
      { update: { reviewed: true } }
    );

    expect(respondInput).toHaveBeenCalledWith({
      responses: [
        { interrupt_id: "int-1", response: { approved: true }, namespace: [] },
        { interrupt_id: "int-2", response: { approved: false }, namespace: [] },
      ],
      update: { reviewed: true },
      config: undefined,
      metadata: undefined,
    }, { strictResume: undefined });

    await controller.dispose();
  });

  it("respond() ignores stale interrupted before resumed run running", async () => {
    let onEvent: ((event: Event) => void) | undefined;
    let releaseRespondInput!: () => void;
    const respondInput = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          releaseRespondInput = resolve;
        })
    );
    const thread = {
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn((listener: (event: Event) => void) => {
        onEvent = listener;
        return vi.fn();
      }),
      close: vi.fn(async () => undefined),
      interrupts: [
        { interruptId: "int-1", payload: { prompt: "Approve?" }, namespace: [] },
      ],
      respondInput,
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({ values: {}, next: ["agent"] })),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State, { prompt: string }>({
      assistantId: "interrupt_graph",
      client: client as never,
      threadId: "thread-1",
    });
    await controller.hydrationPromise;
    onEvent?.(inputRequestedEvent("int-1", { prompt: "Approve?" }));

    const respondPromise = controller.respond({ approved: true });

    // Stale `interrupted` from the run being resumed (can land after
    // input.requested but before respondInput's #prepareForNextRun).
    onEvent?.({
      type: "event",
      event_id: "lifecycle-interrupted-stale",
      seq: 2,
      method: "lifecycle",
      params: {
        namespace: [],
        timestamp: 0,
        data: { event: "interrupted" },
      },
    } as Event);

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(controller.rootStore.getSnapshot().error).toBeUndefined();

    releaseRespondInput();
    await respondPromise;

    onEvent?.({
      type: "event",
      event_id: "lifecycle-failed-3",
      seq: 3,
      method: "lifecycle",
      params: {
        namespace: [],
        timestamp: 0,
        data: { event: "failed", error: "missing OPENAI_API_KEY" },
      },
    } as Event);

    await waitForExpectation(() => {
      expect(
        (controller.rootStore.getSnapshot().error as Error | undefined)?.message
      ).toBe("missing OPENAI_API_KEY");
    });

    await controller.dispose();
  });

  it("surfaces a thread stream failure on rootStore.error and settles submit()", async () => {
    const errorListeners = new Set<(error: Error) => void>();
    const submitRun = vi.fn(async () => ({ run_id: "run-1" }));
    const thread = {
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn((listener: (error: Error) => void) => {
        errorListeners.add(listener);
        return vi.fn(() => {
          errorListeners.delete(listener);
        });
      }),
      onEvent: vi.fn(() => vi.fn()),
      close: vi.fn(async () => undefined),
      interrupts: [],
      ordering: {},
      submitRun,
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({ values: {}, tasks: [] })),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State, unknown>({
      assistantId: "agent",
      client: client as never,
      threadId: "thread-1",
    });
    await controller.hydrationPromise;

    const submitPromise = controller.submit(null);
    await waitForExpectation(() => expect(submitRun).toHaveBeenCalled());
    expect(controller.rootStore.getSnapshot().isLoading).toBe(true);

    for (const listener of errorListeners) {
      listener(new Error("Thread event stream failed: redis gone"));
    }

    await submitPromise;
    const snapshot = controller.rootStore.getSnapshot();
    expect(snapshot.isLoading).toBe(false);
    expect((snapshot.error as Error | undefined)?.message).toBe(
      "Thread event stream failed: redis gone"
    );

    await controller.dispose();
  });

  it("restarts the root pump after a thread stream failure", async () => {
    const errorListeners = new Set<(error: Error) => void>();
    const subscriptions: ReturnType<typeof makePushableSubscription>[] = [];
    let run = 0;
    const submitRun = vi.fn(async () => ({ run_id: `run-${++run}` }));
    const thread = {
      subscribe: vi.fn(async () => {
        const subscription = makePushableSubscription();
        subscriptions.push(subscription);
        return subscription;
      }),
      onError: vi.fn((listener: (error: Error) => void) => {
        errorListeners.add(listener);
        return vi.fn(() => errorListeners.delete(listener));
      }),
      onEvent: vi.fn(() => vi.fn()),
      close: vi.fn(async () => undefined),
      interrupts: [],
      ordering: {},
      submitRun,
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({ values: {}, next: ["agent"] })),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State, unknown>({
      assistantId: "agent",
      client: client as never,
      threadId: "thread-1",
    });
    await controller.hydrationPromise;
    await subscriptions[0]?.started;

    const failedSubmit = controller.submit(null);
    await waitForExpectation(() => expect(submitRun).toHaveBeenCalledTimes(1));
    for (const listener of errorListeners) {
      listener(new Error("Thread event stream failed: redis gone"));
    }
    await failedSubmit;
    await waitForExpectation(() => expect(errorListeners.size).toBe(0));

    const nextSubmit = controller.submit(null);
    await waitForExpectation(() => expect(thread.subscribe).toHaveBeenCalledTimes(2));
    await subscriptions[1]?.started;
    subscriptions[1]?.push(lifecycleEvent("completed", 2));
    await nextSubmit;

    expect(client.threads.stream).toHaveBeenCalledTimes(1);
    expect(submitRun).toHaveBeenCalledTimes(2);
    expect(controller.rootStore.getSnapshot().error).toBeUndefined();
    expect(controller.rootStore.getSnapshot().isLoading).toBe(false);

    await controller.dispose();
  });

  it("respond() surfaces a failed resumed run on rootStore.error", async () => {
    let onEvent: ((event: Event) => void) | undefined;
    const respondInput = vi.fn(async () => undefined);
    const thread = {
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn((listener: (event: Event) => void) => {
        onEvent = listener;
        return vi.fn();
      }),
      close: vi.fn(async () => undefined),
      interrupts: [
        { interruptId: "int-1", payload: { prompt: "Approve?" }, namespace: [] },
      ],
      respondInput,
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({ values: {}, next: ["agent"] })),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State, { prompt: string }>({
      assistantId: "interrupt_graph",
      client: client as never,
      threadId: "thread-1",
    });
    await controller.hydrationPromise;
    onEvent?.(inputRequestedEvent("int-1", { prompt: "Approve?" }));

    await controller.respond({ approved: true });

    // The resumed run later fails (e.g. a missing model key surfaced after
    // the user approved the interrupt). respond() dispatches the resume
    // directly rather than via submit(), so without the background terminal
    // watch this `failed` lifecycle would only flip isLoading and never
    // populate the reactive rootStore.error slot.
    onEvent?.({
      type: "event",
      event_id: "lifecycle-failed-2",
      seq: 2,
      method: "lifecycle",
      params: {
        namespace: [],
        timestamp: 0,
        data: { event: "failed", error: "missing OPENAI_API_KEY" },
      },
    } as Event);

    await waitForExpectation(() => {
      expect(
        (controller.rootStore.getSnapshot().error as Error | undefined)?.message
      ).toBe("missing OPENAI_API_KEY");
    });

    await controller.dispose();
  });

  const twoInterruptThread = (
    respondInput: ReturnType<typeof vi.fn>,
    onListener: (listener: (event: Event) => void) => void
  ) =>
    ({
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn((listener: (event: Event) => void) => {
        onListener(listener);
        return vi.fn();
      }),
      close: vi.fn(async () => undefined),
      interrupts: [
        { interruptId: "int-1", payload: { prompt: "A?" }, namespace: [] },
        { interruptId: "int-2", payload: { prompt: "B?" }, namespace: [] },
      ],
      respondInput,
      startLifecycleWatcher: vi.fn(() => undefined),
    }) as unknown as ThreadStream;

  it("respond() and respondAll() send strict_resume only when asked", async () => {
    let onEvent: ((event: Event) => void) | undefined;
    const respondInput = vi.fn(
      async (_params: unknown, _options?: { strictResume?: boolean }) =>
        undefined
    );
    const thread = twoInterruptThread(respondInput, (listener) => {
      onEvent = listener;
    });
    const client = {
      threads: {
        getState: vi.fn(async () => ({ values: {}, next: ["a", "b"] })),
        stream: vi.fn(() => thread),
      },
    };
    const controller = new StreamController<State, { prompt: string }>({
      assistantId: "interrupt_graph",
      client: client as never,
      threadId: "thread-1",
    });
    await controller.hydrationPromise;
    onEvent?.(inputRequestedEvent("int-1", { prompt: "A?" }));
    onEvent?.(inputRequestedEvent("int-2", { prompt: "B?" }, [], 2));

    await controller.respond(
      { approved: true },
      { interruptId: "int-1", strictResume: true }
    );
    await controller.respondAll({ "int-2": { approved: true } });

    expect(
      respondInput.mock.calls.map(([, options]) => options?.strictResume)
    ).toEqual([true, undefined]);

    await controller.dispose();
  });

  it("a refused strict resume shows the interrupts still waiting again", async () => {
    let onEvent: ((event: Event) => void) | undefined;
    const respondInput = vi.fn(async () => undefined);
    const thread = twoInterruptThread(respondInput, (listener) => {
      onEvent = listener;
    });
    let serverState: Record<string, unknown> = { values: {}, next: ["a", "b"] };
    const client = {
      threads: {
        getState: vi.fn(async () => serverState),
        stream: vi.fn(() => thread),
      },
    };
    const controller = new StreamController<State, { prompt: string }>({
      assistantId: "interrupt_graph",
      client: client as never,
      threadId: "thread-1",
    });
    await controller.hydrationPromise;
    onEvent?.(inputRequestedEvent("int-1", { prompt: "A?" }));
    onEvent?.(inputRequestedEvent("int-2", { prompt: "B?" }, [], 2));
    const openIds = () =>
      controller.rootStore.getSnapshot().interrupts.map(({ id }) => id);
    await waitForExpectation(() => {
      expect(openIds()).toEqual(["int-1", "int-2"]);
    });

    await controller.respondAll(
      { "int-1": "yes", "int-2": "no" },
      { strictResume: true }
    );
    expect(openIds()).toEqual([]);

    serverState = {
      values: {},
      next: ["b"],
      tasks: [
        { id: "task-b", name: "b", interrupts: [{ id: "int-2", value: { prompt: "B?" } }] },
      ],
    };
    onEvent?.({
      type: "event",
      event_id: "lifecycle-failed-3",
      seq: 3,
      method: "lifecycle",
      params: {
        namespace: [],
        timestamp: 0,
        data: {
          event: "failed",
          error: "Unknown or already-consumed interrupt: int-1",
          reason: "not_pending",
          interrupt_ids: ["int-1"],
          pending_ids: ["int-2"],
        },
      },
    } as Event);

    await waitForExpectation(() => {
      expect(openIds()).toEqual(["int-2"]);
    });
    expect(
      isUnknownInterruptError(controller.rootStore.getSnapshot().error)
    ).toBe(true);
    expect(controller.rootStore.getSnapshot().error).toMatchObject({
      name: "UnknownInterruptError",
      message: "Unknown or already-consumed interrupt: int-1",
      reason: "not_pending",
      interruptIds: ["int-1"],
      pendingIds: ["int-2"],
    });

    await controller.dispose();
  });

  it("hides the interrupts another client answered", async () => {
    let onEvent: ((event: Event) => void) | undefined;
    const thread = twoInterruptThread(
      vi.fn(async () => undefined),
      (listener) => {
        onEvent = listener;
      }
    );
    const client = {
      threads: {
        getState: vi.fn(async () => ({ values: {}, next: ["a", "b"] })),
        stream: vi.fn(() => thread),
      },
    };
    const controller = new StreamController<State, { prompt: string }>({
      assistantId: "interrupt_graph",
      client: client as never,
      threadId: "thread-1",
    });
    await controller.hydrationPromise;
    onEvent?.(inputRequestedEvent("int-1", { prompt: "A?" }));
    onEvent?.(inputRequestedEvent("int-2", { prompt: "B?" }, [], 2));
    const openIds = () =>
      controller.rootStore.getSnapshot().interrupts.map(({ id }) => id);
    await waitForExpectation(() => {
      expect(openIds()).toEqual(["int-1", "int-2"]);
    });

    onEvent?.({
      type: "event",
      event_id: "answered-3",
      seq: 3,
      method: "input.answered",
      params: { namespace: [], timestamp: 0, data: { interrupt_ids: ["int-1"] } },
    } as unknown as Event);

    expect(openIds()).toEqual(["int-2"]);

    await controller.dispose();
  });

  it("shows again an interrupt hidden by another client's refused answer", async () => {
    let onEvent: ((event: Event) => void) | undefined;
    const thread = twoInterruptThread(
      vi.fn(async () => undefined),
      (listener) => {
        onEvent = listener;
      }
    );
    let serverState: Record<string, unknown> = { values: {}, next: ["a", "b"] };
    const client = {
      threads: {
        getState: vi.fn(async () => serverState),
        stream: vi.fn(() => thread),
      },
    };
    const controller = new StreamController<State, { prompt: string }>({
      assistantId: "interrupt_graph",
      client: client as never,
      threadId: "thread-1",
    });
    await controller.hydrationPromise;
    onEvent?.(inputRequestedEvent("int-1", { prompt: "A?" }));
    onEvent?.(inputRequestedEvent("int-2", { prompt: "B?" }, [], 2));
    const openIds = () =>
      controller.rootStore.getSnapshot().interrupts.map(({ id }) => id);
    await waitForExpectation(() => {
      expect(openIds()).toEqual(["int-1", "int-2"]);
    });

    onEvent?.({
      type: "event",
      event_id: "answered-3",
      seq: 3,
      method: "input.answered",
      params: {
        namespace: [],
        timestamp: 0,
        data: { interrupt_ids: ["int-1", "int-2"] },
      },
    } as unknown as Event);
    expect(openIds()).toEqual([]);

    serverState = {
      values: {},
      next: ["b"],
      tasks: [
        {
          id: "task-b",
          name: "b",
          interrupts: [{ id: "int-2", value: { prompt: "B?" } }],
        },
      ],
    };
    onEvent?.({
      type: "event",
      event_id: "lifecycle-failed-4",
      seq: 4,
      method: "lifecycle",
      params: {
        namespace: [],
        timestamp: 0,
        data: {
          event: "failed",
          error: "Unknown or already-consumed interrupt: int-1",
          reason: "not_pending",
          interrupt_ids: ["int-1"],
          pending_ids: ["int-2"],
        },
      },
    } as Event);

    await waitForExpectation(() => {
      expect(openIds()).toEqual(["int-2"]);
    });

    await controller.dispose();
  });

  it("respond() surfaces an input.respond dispatch failure on rootStore.error", async () => {
    let onEvent: ((event: Event) => void) | undefined;
    const dispatchError = new Error("network down");
    const respondInput = vi.fn(async () => {
      throw dispatchError;
    });
    const thread = {
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn((listener: (event: Event) => void) => {
        onEvent = listener;
        return vi.fn();
      }),
      close: vi.fn(async () => undefined),
      interrupts: [
        { interruptId: "int-1", payload: { prompt: "Approve?" }, namespace: [] },
      ],
      respondInput,
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({ values: {}, next: ["agent"] })),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State, { prompt: string }>({
      assistantId: "interrupt_graph",
      client: client as never,
      threadId: "thread-1",
    });
    await controller.hydrationPromise;
    onEvent?.(inputRequestedEvent("int-1", { prompt: "Approve?" }));

    await expect(controller.respond({ approved: true })).rejects.toThrow(
      "network down"
    );
    expect(controller.rootStore.getSnapshot().error).toBe(dispatchError);

    await controller.dispose();
  });

  it("respondAll() surfaces a failed batched resume on rootStore.error", async () => {
    let onEvent: ((event: Event) => void) | undefined;
    const respondInput = vi.fn(async () => undefined);
    const thread = {
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn((listener: (event: Event) => void) => {
        onEvent = listener;
        return vi.fn();
      }),
      close: vi.fn(async () => undefined),
      interrupts: [
        { interruptId: "int-1", payload: {}, namespace: [] },
        { interruptId: "int-2", payload: {}, namespace: [] },
      ],
      respondInput,
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({ values: {}, next: ["agent"] })),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State, unknown>({
      assistantId: "human-in-the-loop",
      client: client as never,
      threadId: "thread-1",
    });
    await controller.hydrationPromise;

    await controller.respondAll({
      "int-1": { approved: true },
      "int-2": { approved: false },
    });

    onEvent?.({
      type: "event",
      event_id: "lifecycle-failed-2",
      seq: 2,
      method: "lifecycle",
      params: {
        namespace: [],
        timestamp: 0,
        data: { event: "failed", error: "tool authorization rejected" },
      },
    } as Event);

    await waitForExpectation(() => {
      expect(
        (controller.rootStore.getSnapshot().error as Error | undefined)?.message
      ).toBe("tool authorization rejected");
    });

    await controller.dispose();
  });

  it("submit() preserves lifecycle.code on rootStore.error and onError", async () => {
    let onEvent: ((event: Event) => void) | undefined;
    const submitRun = vi.fn(async () => ({ run_id: "run-1" }));
    const thread = {
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn((listener: (event: Event) => void) => {
        onEvent = listener;
        return vi.fn();
      }),
      close: vi.fn(async () => undefined),
      interrupts: [],
      submitRun,
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({ values: {}, tasks: [] })),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State, unknown>({
      assistantId: "agent",
      client: client as never,
      threadId: "thread-1",
    });
    await controller.hydrationPromise;

    const onError = vi.fn();
    const submitPromise = controller.submit(null, { onError });
    await waitForExpectation(() => expect(submitRun).toHaveBeenCalled());

    onEvent?.({
      type: "event",
      event_id: "lifecycle-failed-code",
      seq: 1,
      method: "lifecycle",
      params: {
        namespace: [],
        timestamp: 0,
        data: {
          event: "failed",
          error: "opaque failure",
          code: "AUTH_EXPIRED",
        },
      },
    } as Event);

    await submitPromise;
    const snapshotError = controller.rootStore.getSnapshot().error as Error & {
      code?: string;
    };
    expect(snapshotError).toBeInstanceOf(Error);
    expect(snapshotError.message).toBe("opaque failure");
    expect(snapshotError.code).toBe("AUTH_EXPIRED");
    expect(onError).toHaveBeenCalledTimes(1);
    expect((onError.mock.calls[0][0] as { code?: string }).code).toBe(
      "AUTH_EXPIRED"
    );

    await controller.dispose();
  });

  it.each([
    { label: "missing", data: { event: "failed", error: "opaque failure" } },
    {
      label: "empty",
      data: { event: "failed", error: "opaque failure", code: "" },
    },
    {
      label: "non-string",
      data: { event: "failed", error: "opaque failure", code: 401 },
    },
  ])(
    "submit() does not attach a $label lifecycle code",
    async ({ data }) => {
      let onEvent: ((event: Event) => void) | undefined;
      const submitRun = vi.fn(async () => ({ run_id: "run-1" }));
      const thread = {
        subscribe: vi.fn(async () => makeNeverEndingSubscription()),
        onError: vi.fn(() => vi.fn()),
        onEvent: vi.fn((listener: (event: Event) => void) => {
          onEvent = listener;
          return vi.fn();
        }),
        close: vi.fn(async () => undefined),
        interrupts: [],
        submitRun,
        startLifecycleWatcher: vi.fn(() => undefined),
      } as unknown as ThreadStream;
      const client = {
        threads: {
          getState: vi.fn(async () => ({ values: {}, tasks: [] })),
          stream: vi.fn(() => thread),
        },
      };

      const controller = new StreamController<State, unknown>({
        assistantId: "agent",
        client: client as never,
        threadId: "thread-1",
      });
      await controller.hydrationPromise;

      const onError = vi.fn();
      const submitPromise = controller.submit(null, { onError });
      await waitForExpectation(() => expect(submitRun).toHaveBeenCalled());

      onEvent?.({
        type: "event",
        event_id: "lifecycle-failed-no-code",
        seq: 1,
        method: "lifecycle",
        params: {
          namespace: [],
          timestamp: 0,
          data,
        },
      } as Event);

      await submitPromise;
      const snapshotError = controller.rootStore.getSnapshot().error as Error;
      expect(snapshotError.message).toBe("opaque failure");
      expect("code" in snapshotError).toBe(false);
      expect(onError).toHaveBeenCalledTimes(1);
      expect("code" in (onError.mock.calls[0][0] as object)).toBe(false);

      await controller.dispose();
    }
  );

  it("respond() preserves lifecycle.code on a failed resumed run", async () => {
    let onEvent: ((event: Event) => void) | undefined;
    const respondInput = vi.fn(async () => undefined);
    const thread = {
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn((listener: (event: Event) => void) => {
        onEvent = listener;
        return vi.fn();
      }),
      close: vi.fn(async () => undefined),
      interrupts: [
        { interruptId: "int-1", payload: { prompt: "Approve?" }, namespace: [] },
      ],
      respondInput,
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({ values: {}, next: ["agent"] })),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State, { prompt: string }>({
      assistantId: "interrupt_graph",
      client: client as never,
      threadId: "thread-1",
    });
    await controller.hydrationPromise;
    onEvent?.(inputRequestedEvent("int-1", { prompt: "Approve?" }));

    await controller.respond({ approved: true });

    onEvent?.({
      type: "event",
      event_id: "lifecycle-failed-code",
      seq: 2,
      method: "lifecycle",
      params: {
        namespace: [],
        timestamp: 0,
        data: {
          event: "failed",
          error: "opaque failure",
          code: "AUTH_EXPIRED",
        },
      },
    } as Event);

    await waitForExpectation(() => {
      const error = controller.rootStore.getSnapshot().error as Error & {
        code?: string;
      };
      expect(error?.message).toBe("opaque failure");
      expect(error?.code).toBe("AUTH_EXPIRED");
    });

    await controller.dispose();
  });

  it("respondAll() preserves lifecycle.code and refusal on a failed batched resume", async () => {
    let onEvent: ((event: Event) => void) | undefined;
    const respondInput = vi.fn(async () => undefined);
    const thread = {
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn((listener: (event: Event) => void) => {
        onEvent = listener;
        return vi.fn();
      }),
      close: vi.fn(async () => undefined),
      interrupts: [
        { interruptId: "int-1", payload: {}, namespace: [] },
        { interruptId: "int-2", payload: {}, namespace: [] },
      ],
      respondInput,
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({ values: {}, next: ["agent"] })),
        stream: vi.fn(() => thread),
      },
    };

    const controller = new StreamController<State, unknown>({
      assistantId: "human-in-the-loop",
      client: client as never,
      threadId: "thread-1",
    });
    await controller.hydrationPromise;

    await controller.respondAll({
      "int-1": { approved: true },
      "int-2": { approved: false },
    });

    onEvent?.({
      type: "event",
      event_id: "lifecycle-failed-code-refusal",
      seq: 2,
      method: "lifecycle",
      params: {
        namespace: [],
        timestamp: 0,
        data: {
          event: "failed",
          error: "Unknown or already-consumed interrupt: int-1",
          code: "AUTH_EXPIRED",
          reason: "not_pending",
          interrupt_ids: ["int-1"],
          pending_ids: ["int-2"],
        },
      },
    } as Event);

    await waitForExpectation(() => {
      const error = controller.rootStore.getSnapshot().error;
      expect(isUnknownInterruptError(error)).toBe(true);
      expect(error).toMatchObject({
        name: "UnknownInterruptError",
        message: "Unknown or already-consumed interrupt: int-1",
        reason: "not_pending",
        interruptIds: ["int-1"],
        pendingIds: ["int-2"],
        code: "AUTH_EXPIRED",
      });
    });

    await controller.dispose();
  });

  it.each([
    { label: "missing", data: { event: "failed", error: "opaque failure" } },
    {
      label: "empty",
      data: { event: "failed", error: "opaque failure", code: "" },
    },
    {
      label: "non-string",
      data: { event: "failed", error: "opaque failure", code: 401 },
    },
  ])(
    "respond() does not attach a $label lifecycle code",
    async ({ data }) => {
      let onEvent: ((event: Event) => void) | undefined;
      const respondInput = vi.fn(async () => undefined);
      const thread = {
        subscribe: vi.fn(async () => makeNeverEndingSubscription()),
        onError: vi.fn(() => vi.fn()),
        onEvent: vi.fn((listener: (event: Event) => void) => {
          onEvent = listener;
          return vi.fn();
        }),
        close: vi.fn(async () => undefined),
        interrupts: [
          {
            interruptId: "int-1",
            payload: { prompt: "Approve?" },
            namespace: [],
          },
        ],
        respondInput,
        startLifecycleWatcher: vi.fn(() => undefined),
      } as unknown as ThreadStream;
      const client = {
        threads: {
          getState: vi.fn(async () => ({ values: {}, next: ["agent"] })),
          stream: vi.fn(() => thread),
        },
      };

      const controller = new StreamController<State, { prompt: string }>({
        assistantId: "interrupt_graph",
        client: client as never,
        threadId: "thread-1",
      });
      await controller.hydrationPromise;
      onEvent?.(inputRequestedEvent("int-1", { prompt: "Approve?" }));

      await controller.respond({ approved: true });

      onEvent?.({
        type: "event",
        event_id: "lifecycle-failed-no-code",
        seq: 2,
        method: "lifecycle",
        params: {
          namespace: [],
          timestamp: 0,
          data,
        },
      } as Event);

      await waitForExpectation(() => {
        const error = controller.rootStore.getSnapshot().error as Error;
        expect(error?.message).toBe("opaque failure");
        expect("code" in error).toBe(false);
      });

      await controller.dispose();
    }
  );

  // ---------- discovery reconciliation on reconnect ----------

  function discoveryThread() {
    let onEvent: ((event: Event) => void) | undefined;
    const thread = {
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn((listener: (event: Event) => void) => {
        onEvent = listener;
        return vi.fn();
      }),
      close: vi.fn(async () => undefined),
      interrupts: [],
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    return { thread, getOnEvent: () => onEvent };
  }

  function checkpointState(ns: string, id: string) {
    return {
      thread_id: "thread-1",
      checkpoint_ns: ns,
      checkpoint_id: id,
      checkpoint_map: null,
    };
  }

  const taskMessages = [
    {
      type: "ai",
      id: "orchestrator",
      tool_calls: [
        {
          id: "task-1",
          name: "task",
          args: { description: "Do research", subagent_type: "researcher" },
        },
      ],
    },
    { type: "tool", id: "r1", tool_call_id: "task-1", content: "done" },
  ];

  it("hydrate seeds subagentStore from getState messages before any SSE event", async () => {
    const { thread } = discoveryThread();
    const client = {
      threads: {
        getState: vi.fn(async () => ({ values: { messages: taskMessages } })),
        getHistory: vi.fn(async () => []),
        stream: vi.fn(() => thread),
      },
    };
    const controller = new StreamController<State, unknown>({
      assistantId: "deep_agent",
      client: client as never,
      threadId: "thread-1",
    });
    await controller.hydrationPromise;

    expect(controller.subagentStore.getSnapshot().get("task-1")).toMatchObject({
      name: "researcher",
      namespace: ["tools:task-1"],
      status: "complete",
    });

    await controller.dispose();
  });

  it("hydrate promotes subagent execution namespace from getHistory", async () => {
    const { thread } = discoveryThread();
    // Shaped like a `select: ["checkpoint", "tasks"]` page: no `values`.
    const getHistory = vi.fn(async (_threadId: string, _options?: unknown) => [
      {
        tasks: [
          {
            id: "exec-1",
            name: "tools",
            path: ["__pregel_push", 0],
            result: { messages: [{ type: "tool", tool_call_id: "task-1" }] },
          },
        ],
        checkpoint: checkpointState("", "cp-1"),
      },
    ]);
    const client = {
      threads: {
        getState: vi.fn(async () => ({ values: { messages: taskMessages } })),
        getHistory,
        stream: vi.fn(() => thread),
      },
    };
    const controller = new StreamController<State, unknown>({
      assistantId: "deep_agent",
      client: client as never,
      threadId: "thread-1",
    });
    await controller.hydrationPromise;

    await waitForExpectation(() => {
      expect(
        controller.subagentStore.getSnapshot().get("task-1")?.namespace
      ).toEqual(["tools:exec-1"]);
    });
    expect(getHistory).toHaveBeenCalledTimes(1);
    expect(getHistory.mock.calls[0][1]).toEqual({
      limit: 20,
      select: ["checkpoint", "tasks"],
    });

    await controller.dispose();
  });

  it("hydrate seeds subgraphStore from a values-only (single-level) subgraph in getHistory", async () => {
    const { thread } = discoveryThread();
    // The values-only subgraph shape: the host checkpoint namespace appears
    // with NO deeper `research:u1|...` descendant. The old strict-prefix
    // rule dropped these, so the card only reappeared once SSE replay
    // arrived; hydrate must now seed it directly from getHistory.
    // Shaped like a `select: ["checkpoint", "tasks"]` page: no `values`.
    const getHistory = vi.fn(async () => [
      {
        tasks: [],
        checkpoint: checkpointState("research:u1", "cp-a"),
      },
    ]);
    const client = {
      threads: {
        getState: vi.fn(async () => ({ values: {}, next: ["agent"] })),
        getHistory,
        stream: vi.fn(() => thread),
      },
    };
    const controller = new StreamController<State, unknown>({
      assistantId: "subgraph_graph",
      client: client as never,
      threadId: "thread-1",
    });
    await controller.hydrationPromise;
    // Non-blocking: hydration resolves before the history fetch lands.
    expect(controller.subgraphStore.getSnapshot().size).toBe(0);

    await waitForExpectation(() => {
      expect(controller.subgraphStore.getSnapshot().get("research:u1")).toMatchObject(
        { nodeName: "research", status: "complete" }
      );
    });

    await controller.dispose();
  });

  it("resolveSubagentNamespace promotes one subagent and de-dupes concurrent calls", async () => {
    const { thread, getOnEvent } = discoveryThread();
    const getHistory = vi.fn(async () => [
      {
        values: {},
        tasks: [
          {
            id: "exec-9",
            name: "tools",
            path: ["__pregel_push", 0],
            result: { messages: [{ type: "tool", tool_call_id: "task-1" }] },
          },
        ],
        checkpoint: checkpointState("", "cp-1"),
      },
    ]);
    const client = {
      threads: {
        // getState returns null → threadExists false → no hydrate-time
        // history seed, so getHistory calls come only from resolve().
        getState: vi.fn(async () => null),
        getHistory,
        stream: vi.fn(() => thread),
      },
    };
    const controller = new StreamController<State, unknown>({
      assistantId: "deep_agent",
      client: client as never,
      threadId: "thread-1",
    });
    await controller.hydrationPromise;

    // Discover a default-only subagent via the root pump.
    getOnEvent()?.(valuesEvent([taskMessages[0]], 1));
    expect(
      controller.subagentStore.getSnapshot().get("task-1")?.namespace
    ).toEqual(["tools:task-1"]);

    await Promise.all([
      controller.resolveSubagentNamespace("task-1"),
      controller.resolveSubagentNamespace("task-1"),
    ]);

    expect(
      controller.subagentStore.getSnapshot().get("task-1")?.namespace
    ).toEqual(["tools:exec-9"]);
    expect(getHistory).toHaveBeenCalledTimes(1);

    await controller.dispose();
  });

  it("resolveSubagentNamespace skips an already-promoted subagent", async () => {
    const { thread, getOnEvent } = discoveryThread();
    const getHistory = vi.fn(async () => []);
    const client = {
      threads: {
        getState: vi.fn(async () => null),
        getHistory,
        stream: vi.fn(() => thread),
      },
    };
    const controller = new StreamController<State, unknown>({
      assistantId: "deep_agent",
      client: client as never,
      threadId: "thread-1",
    });
    await controller.hydrationPromise;

    getOnEvent()?.(valuesEvent([taskMessages[0]], 1));
    // Promote via an execution-namespace values event (SSE replay).
    getOnEvent()?.({
      type: "event",
      event_id: "values-exec",
      seq: 2,
      method: "values",
      params: {
        namespace: ["tools:exec-existing"],
        timestamp: 0,
        data: { messages: [{ type: "human", content: "Do research" }] },
      },
    } as Event);
    expect(
      controller.subagentStore.getSnapshot().get("task-1")?.namespace
    ).toEqual(["tools:exec-existing"]);

    await controller.resolveSubagentNamespace("task-1");
    expect(getHistory).not.toHaveBeenCalled();

    await controller.dispose();
  });

  it("coalesces concurrent per-card resolves onto the single hydrate seed", async () => {
    const { thread } = discoveryThread();
    // Three subagents spawned in one AI turn → three default-only cards
    // after checkpoint-message seeding.
    const multiTaskMessages = [
      {
        type: "ai",
        id: "orchestrator",
        tool_calls: [
          { id: "task-1", name: "task", args: { subagent_type: "r1" } },
          { id: "task-2", name: "task", args: { subagent_type: "r2" } },
          { id: "task-3", name: "task", args: { subagent_type: "r3" } },
        ],
      },
      { type: "tool", id: "t1", tool_call_id: "task-1", content: "done" },
      { type: "tool", id: "t2", tool_call_id: "task-2", content: "done" },
      { type: "tool", id: "t3", tool_call_id: "task-3", content: "done" },
    ];

    // Gate the seed's getHistory so the per-card resolves run while it is
    // still in flight — the real reconnect race the coalescing fixes.
    let releaseHistory: () => void = () => undefined;
    const historyGate = new Promise<void>((resolve) => {
      releaseHistory = resolve;
    });
    const getHistory = vi.fn(async () => {
      await historyGate;
      return [
        {
          values: { messages: multiTaskMessages },
          tasks: [
            {
              id: "exec-1",
              name: "tools",
              path: ["__pregel_push", 0],
              result: { messages: [{ type: "tool", tool_call_id: "task-1" }] },
            },
            {
              id: "exec-2",
              name: "tools",
              path: ["__pregel_push", 1],
              result: { messages: [{ type: "tool", tool_call_id: "task-2" }] },
            },
            {
              id: "exec-3",
              name: "tools",
              path: ["__pregel_push", 2],
              result: { messages: [{ type: "tool", tool_call_id: "task-3" }] },
            },
          ],
          checkpoint: checkpointState("", "cp-1"),
        },
      ];
    });
    const client = {
      threads: {
        getState: vi.fn(async () => ({
          values: { messages: multiTaskMessages },
        })),
        getHistory,
        stream: vi.fn(() => thread),
      },
    };
    const controller = new StreamController<State, unknown>({
      assistantId: "deep_agent",
      client: client as never,
      threadId: "thread-1",
    });
    await controller.hydrationPromise;

    // All three seeded from checkpoint messages, still default-only.
    expect(controller.subagentStore.getSnapshot().size).toBe(3);

    // Cards mount and resolve concurrently WHILE the seed is in flight.
    const resolves = Promise.all([
      controller.resolveSubagentNamespace("task-1"),
      controller.resolveSubagentNamespace("task-2"),
      controller.resolveSubagentNamespace("task-3"),
    ]);
    releaseHistory();
    await resolves;

    // One history read total — the shared seed — not one walk per card.
    expect(getHistory).toHaveBeenCalledTimes(1);
    const snapshot = controller.subagentStore.getSnapshot();
    expect(snapshot.get("task-1")?.namespace).toEqual(["tools:exec-1"]);
    expect(snapshot.get("task-2")?.namespace).toEqual(["tools:exec-2"]);
    expect(snapshot.get("task-3")?.namespace).toEqual(["tools:exec-3"]);

    await controller.dispose();
  });

  it("does not apply stale state or reconnect when the thread is cleared during hydrate", async () => {
    // Regression: hydrate() re-reads the thread id after awaiting getState().
    // If the id is cleared while that await is in flight (host clears it,
    // hydrate(null), or the component unmounts during navigation), the stale
    // hydrate must not (a) apply the fetched state to a thread we've left, nor
    // (b) open a reconnect via threads.stream(null, …) — which reads `.fetch`
    // off the null options object and throws.
    let resolveGetState!: (value: {
      values: { messages: unknown[] };
      next: string[];
    }) => void;
    const getState = vi.fn(
      () =>
        new Promise<{ values: { messages: unknown[] }; next: string[] }>(
          (resolve) => {
            resolveGetState = resolve;
          }
        )
    );
    const thread = {
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn(() => vi.fn()),
      close: vi.fn(async () => undefined),
      interrupts: [],
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    // Typed params so `stream.mock.calls[i][0]` is indexable in the assertion
    // below (a bare `() => thread` infers a zero-arg tuple).
    const stream = vi.fn((_threadId?: unknown, _options?: unknown) => thread);
    const client = { threads: { getState, stream } };

    const controller = new StreamController<State, unknown>({
      assistantId: "agent",
      client: client as never,
      threadId: "thread-1",
    });

    // The constructor's hydrate("thread-1") is now suspended on getState().
    // Clear the thread id, then let getState() resolve with a non-empty
    // (active) thread state so the stale hydrate resumes.
    await controller.hydrate(null);
    resolveGetState({
      values: {
        messages: [{ type: "human", content: "old thread message", id: "h-1" }],
      },
      next: ["agent"],
    });
    await new Promise((resolve) => setTimeout(resolve, 20));

    // Stale fetched state must not repopulate the cleared thread, and the
    // reconnect must never be opened with a null thread id.
    expect(controller.rootStore.getSnapshot().messages).toHaveLength(0);
    for (const call of stream.mock.calls) {
      expect(call[0]).not.toBeNull();
    }

    await controller.dispose();
  });
});

describe("StreamController never-checkpointed messages (#2904)", () => {
  const ids = (controller: StreamController<State>) =>
    controller.rootStore
      .getSnapshot()
      .messages.map((m) => (m as { id?: string }).id);

  const seeded = [
    { type: "human", id: "human-1", content: "hi" },
    { type: "ai", id: "ai-1", content: "hello" },
  ];

  function setup(options?: { next?: string[]; step?: number }) {
    const subscription = makePushableSubscription();
    let runN = 0;
    const thread = {
      subscribe: vi.fn(async () => subscription),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn(() => vi.fn()),
      close: vi.fn(async () => undefined),
      interrupts: [],
      submitRun: vi.fn(async () => ({ run_id: `run-${++runN}` })),
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const client = {
      threads: {
        getState: vi.fn(async () => ({
          values: { messages: seeded },
          next: options?.next ?? [],
          tasks: [],
          checkpoint: { checkpoint_id: `cp-${options?.step ?? 2}` },
          metadata: { step: options?.step ?? 2 },
        })),
        getHistory: vi.fn(async () => []),
        stream: vi.fn(() => thread),
      },
      runs: { cancel: vi.fn(async () => undefined) },
    };
    const controller = new StreamController<State>({
      assistantId: "agent",
      client: client as never,
      threadId: "thread-1",
    });
    return { subscription, thread, client, controller };
  }

  const settle = () => new Promise((r) => setTimeout(r, 20));

  it("drops the stopped turn's streamed message and keeps it out of the next turn", async () => {
    const { subscription, client, controller } = setup();
    await controller.hydrationPromise;

    const human2 = { type: "human", id: "human-2", content: "write an essay" };
    void controller.submit({ messages: [human2] });
    await subscription.started;
    let seq = 0;
    subscription.push(lifecycleEvent("running", ++seq));
    subscription.push(checkpointsEvent(3, ++seq));
    subscription.push(valuesEvent([...seeded, human2], ++seq));
    subscription.push(messageStartEvent("ai-2-cancelled", ++seq));
    subscription.push(messageDeltaEvent(++seq, "Once upon a"));
    await waitForExpectation(() => {
      expect(ids(controller)).toContain("ai-2-cancelled");
    });

    await controller.stop();
    expect(client.runs.cancel).toHaveBeenCalledWith("thread-1", "run-1");
    expect(ids(controller)).toEqual(["human-1", "ai-1", "human-2"]);
    subscription.push(lifecycleEvent("interrupted", ++seq));

    const human3 = { type: "human", id: "human-3", content: "never mind" };
    void controller.submit({ messages: [human3] });
    await settle();
    subscription.push(lifecycleEvent("running", ++seq));
    subscription.push(checkpointsEvent(4, ++seq));
    subscription.push(valuesEvent([...seeded, human2, human3], ++seq));
    subscription.push(messageStartEvent("ai-3", ++seq));
    subscription.push(messageDeltaEvent(++seq, "Ok!"));
    subscription.push(checkpointsEvent(5, ++seq));
    subscription.push(
      valuesEvent(
        [...seeded, human2, human3, { type: "ai", id: "ai-3", content: "Ok!" }],
        ++seq
      )
    );
    subscription.push(lifecycleEvent("completed", ++seq));

    await waitForExpectation(() => {
      expect(ids(controller)).toEqual([
        "human-1",
        "ai-1",
        "human-2",
        "human-3",
        "ai-3",
      ]);
    });
    await settle();
    expect(ids(controller)).not.toContain("ai-2-cancelled");

    await controller.dispose();
  });

  it("does not resurrect a cancelled run's message from the replay on a fresh connect", async () => {
    const { subscription, controller } = setup({ next: ["agent"] });
    await controller.hydrationPromise;
    await subscription.started;

    let seq = 0;
    subscription.push(lifecycleEvent("running", ++seq));
    subscription.push(checkpointsEvent(2, ++seq));
    subscription.push(valuesEvent(seeded, ++seq));
    subscription.push(messageStartEvent("ai-x", ++seq));
    subscription.push(messageDeltaEvent(++seq, "partial"));
    subscription.push(lifecycleEvent("interrupted", ++seq));
    await settle();

    expect(ids(controller)).not.toContain("ai-x");
    expect(ids(controller)).toEqual(["human-1", "ai-1"]);

    await controller.dispose();
  });

  it("drops ghosts from several replayed cancelled runs, terminals in separate chunks", async () => {
    const { subscription, controller } = setup({ next: ["agent"], step: 4 });
    await controller.hydrationPromise;
    await subscription.started;

    let seq = 0;
    subscription.push(lifecycleEvent("running", ++seq));
    subscription.push(checkpointsEvent(3, ++seq));
    subscription.push(valuesEvent(seeded, ++seq));
    subscription.push(messageStartEvent("ai-ghost-1", ++seq));
    subscription.push(messageDeltaEvent(++seq, "first"));
    subscription.push(lifecycleEvent("interrupted", ++seq));
    await settle();

    subscription.push(lifecycleEvent("running", ++seq));
    subscription.push(checkpointsEvent(4, ++seq));
    subscription.push(valuesEvent(seeded, ++seq));
    subscription.push(messageStartEvent("ai-ghost-2", ++seq));
    subscription.push(messageDeltaEvent(++seq, "second"));
    await settle();
    subscription.push(lifecycleEvent("interrupted", ++seq));
    await settle();

    expect(ids(controller)).toEqual(["human-1", "ai-1"]);

    await controller.dispose();
  });

  it("never hides a completed run's checkpointed reply, even transiently", async () => {
    const { subscription, controller } = setup();
    await controller.hydrationPromise;

    let seen = false;
    let vanished = false;
    const unsubscribe = controller.rootStore.subscribe(() => {
      const present = ids(controller).includes("ai-2");
      if (present) seen = true;
      else if (seen) vanished = true;
    });

    const human2 = { type: "human", id: "human-2", content: "next" };
    void controller.submit({ messages: [human2] });
    await subscription.started;
    let seq = 0;
    subscription.push(lifecycleEvent("running", ++seq));
    subscription.push(checkpointsEvent(3, ++seq));
    subscription.push(valuesEvent([...seeded, human2], ++seq));
    subscription.push(messageStartEvent("ai-2", ++seq));
    subscription.push(messageDeltaEvent(++seq, "Sure"));
    await settle();
    subscription.push(messageDeltaEvent(++seq, ", done."));
    await settle();
    subscription.push(checkpointsEvent(4, ++seq));
    subscription.push(
      valuesEvent(
        [...seeded, human2, { type: "ai", id: "ai-2", content: "Sure, done." }],
        ++seq
      )
    );
    await settle();
    subscription.push(lifecycleEvent("completed", ++seq));
    await settle();
    subscription.push(lifecycleEvent("running", ++seq));
    await settle();

    expect(seen).toBe(true);
    expect(vanished).toBe(false);
    expect(ids(controller)).toEqual(["human-1", "ai-1", "human-2", "ai-2"]);

    unsubscribe();
    await controller.dispose();
  });

  it("disconnect() does not cancel the run and keeps its messages", async () => {
    const { subscription, client, controller } = setup({ next: ["agent"] });
    await controller.hydrationPromise;
    await subscription.started;
    subscription.push(lifecycleEvent("running", 1));
    subscription.push(messageStartEvent("ai-live", 2));
    subscription.push(messageDeltaEvent(3, "still going"));
    await waitForExpectation(() => {
      expect(ids(controller)).toContain("ai-live");
    });

    await controller.disconnect();
    await settle();
    expect(client.runs.cancel).not.toHaveBeenCalled();
    expect(ids(controller)).toContain("ai-live");

    await controller.dispose();
  });

  it("ignores late deltas for a dropped message but restores it if a snapshot carries it", async () => {
    const { subscription, controller } = setup();
    await controller.hydrationPromise;

    const human2 = { type: "human", id: "human-2", content: "go" };
    void controller.submit({ messages: [human2] });
    await subscription.started;
    let seq = 0;
    subscription.push(lifecycleEvent("running", ++seq));
    subscription.push(checkpointsEvent(3, ++seq));
    subscription.push(valuesEvent([...seeded, human2], ++seq));
    subscription.push(messageStartEvent("ai-2", ++seq));
    subscription.push(messageDeltaEvent(++seq, "Part"));
    await waitForExpectation(() => {
      expect(ids(controller)).toContain("ai-2");
    });

    await controller.stop();
    expect(ids(controller)).not.toContain("ai-2");

    subscription.push(messageDeltaEvent(++seq, "ial"));
    await settle();
    expect(ids(controller)).not.toContain("ai-2");

    subscription.push(checkpointsEvent(4, ++seq));
    subscription.push(
      valuesEvent(
        [...seeded, human2, { type: "ai", id: "ai-2", content: "Partial" }],
        ++seq
      )
    );
    await settle();
    expect(ids(controller)).toEqual(["human-1", "ai-1", "human-2", "ai-2"]);

    await controller.dispose();
  });
  it("keeps a finished reply through a pause for input and replaces it on resume", async () => {
    const { subscription, controller } = setup();
    await controller.hydrationPromise;

    const human2 = { type: "human", id: "human-2", content: "[hitl]" };
    void controller.submit({ messages: [human2] });
    await subscription.started;
    let seq = 0;
    subscription.push(lifecycleEvent("running", ++seq));
    subscription.push(checkpointsEvent(3, ++seq));
    subscription.push(valuesEvent([...seeded, human2], ++seq));
    subscription.push(messageStartEvent("ai-draft-1", ++seq));
    subscription.push(messageDeltaEvent(++seq, "Draft"));
    subscription.push(messageFinishEvent(++seq));
    subscription.push(lifecycleEvent("interrupted", ++seq));
    await settle();
    expect(ids(controller)).toEqual(["human-1", "ai-1", "human-2", "ai-draft-1"]);

    // The resumed run re-runs the node and streams the reply again.
    subscription.push(lifecycleEvent("running", ++seq));
    await settle();
    expect(ids(controller)).toEqual(["human-1", "ai-1", "human-2"]);
    subscription.push(messageStartEvent("ai-draft-2", ++seq));
    subscription.push(messageDeltaEvent(++seq, "Draft"));
    subscription.push(messageFinishEvent(++seq));
    subscription.push(checkpointsEvent(4, ++seq));
    subscription.push(
      valuesEvent(
        [...seeded, human2, { type: "ai", id: "ai-draft-2", content: "Draft" }],
        ++seq
      )
    );
    subscription.push(lifecycleEvent("completed", ++seq));
    await settle();
    expect(ids(controller)).toEqual(["human-1", "ai-1", "human-2", "ai-draft-2"]);

    await controller.dispose();
  });

  it("keeps a finished reply when a replayed terminal reports interrupted", async () => {
    const { subscription, controller } = setup({ next: ["agent"] });
    await controller.hydrationPromise;
    await subscription.started;

    let seq = 0;
    subscription.push(lifecycleEvent("running", ++seq));
    subscription.push(checkpointsEvent(2, ++seq));
    subscription.push(valuesEvent(seeded, ++seq));
    subscription.push(messageStartEvent("ai-done", ++seq));
    subscription.push(messageDeltaEvent(++seq, "All done"));
    subscription.push(messageFinishEvent(++seq));
    subscription.push(lifecycleEvent("interrupted", ++seq));
    await settle();

    expect(ids(controller)).toEqual(["human-1", "ai-1", "ai-done"]);

    await controller.dispose();
  });

  it("keeps a finished but uncommitted reply after stop() until the next run starts", async () => {
    const { subscription, controller } = setup();
    await controller.hydrationPromise;

    const human2 = { type: "human", id: "human-2", content: "go" };
    void controller.submit({ messages: [human2] });
    await subscription.started;
    let seq = 0;
    subscription.push(lifecycleEvent("running", ++seq));
    subscription.push(checkpointsEvent(3, ++seq));
    subscription.push(valuesEvent([...seeded, human2], ++seq));
    subscription.push(messageStartEvent("ai-2", ++seq));
    subscription.push(messageDeltaEvent(++seq, "Finished"));
    subscription.push(messageFinishEvent(++seq));
    await waitForExpectation(() => {
      expect(ids(controller)).toContain("ai-2");
    });

    await controller.stop();
    subscription.push(lifecycleEvent("interrupted", ++seq));
    await settle();
    expect(ids(controller)).toContain("ai-2");

    subscription.push(lifecycleEvent("running", ++seq));
    await settle();
    expect(ids(controller)).not.toContain("ai-2");

    await controller.dispose();
  });
  it.each([
    { label: "a running thread", next: ["agent"] },
    { label: "an idle thread", next: [] as string[] },
  ])(
    "never rebuilds a dropped message from a replayed message-start on $label",
    async ({ next }) => {
      // hydrate() seeds and seals both threads at step 2. The idle one
      // starts its run with a submit.
      const { subscription, controller } = setup({ next });
      await controller.hydrationPromise;

      const human2 = { type: "human", id: "human-2", content: "go" };
      if (next.length === 0) void controller.submit({ messages: [human2] });
      await subscription.started;
      let seq = 0;
      subscription.push(lifecycleEvent("running", ++seq));
      subscription.push(checkpointsEvent(3, ++seq));
      subscription.push(valuesEvent([...seeded, human2], ++seq));
      subscription.push(messageStartEvent("ai-cut", ++seq));
      subscription.push(messageDeltaEvent(++seq, "Part"));
      subscription.push(lifecycleEvent("interrupted", ++seq));
      await waitForExpectation(() => {
        expect(ids(controller)).toEqual(["human-1", "ai-1", "human-2"]);
      });

      let reappeared = false;
      const unsubscribe = controller.rootStore.subscribe(() => {
        if (ids(controller).includes("ai-cut")) reappeared = true;
      });

      // A later checkpoint moves past every seal step, then the cut-off
      // message is replayed from its start.
      subscription.push(checkpointsEvent(4, ++seq));
      subscription.push(valuesEvent([...seeded, human2], ++seq));
      await settle();
      subscription.push(messageStartEvent("ai-cut", ++seq));
      subscription.push(messageDeltaEvent(++seq, "Part"));
      await settle();
      subscription.push(lifecycleEvent("interrupted", ++seq));
      await settle();

      expect(reappeared).toBe(false);
      expect(ids(controller)).toEqual(["human-1", "ai-1", "human-2"]);

      unsubscribe();
      await controller.dispose();
    }
  );
});

describe("StreamController stop() after respond()", () => {
  function setup(respondInput = vi.fn(async () => undefined)) {
    const listeners = new Set<(event: Event) => void>();
    const thread = {
      subscribe: vi.fn(async () => makeNeverEndingSubscription()),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn((listener: (event: Event) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      }),
      close: vi.fn(async () => undefined),
      ordering: {},
      interrupts: [
        { interruptId: "int-1", payload: {}, namespace: [] },
        { interruptId: "int-2", payload: {}, namespace: [] },
      ],
      respondInput,
      submitRun: vi.fn(async () => ({ run_id: "run-5" })),
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const cancel = vi.fn(async () => undefined);
    const client = {
      threads: {
        getState: vi.fn(async () => ({
          values: {},
          next: ["review"],
          tasks: [
            {
              interrupts: [
                { id: "int-1", value: {} },
                { id: "int-2", value: {} },
              ],
            },
          ],
        })),
        stream: vi.fn(() => thread),
      },
      runs: { cancel },
    };
    const controller = new StreamController<State>({
      assistantId: "agent",
      client: client as never,
      threadId: "thread-1",
    });
    const emit = (event: Event) => {
      for (const listener of [...listeners]) listener(event);
    };
    return { controller, cancel, emit };
  }

  it("cancels the run respond() started", async () => {
    const { controller, cancel, emit } = setup();
    await controller.hydrationPromise;

    await controller.respond({ approved: true }, { interruptId: "int-1" });
    emit(runLifecycleEvent("run-2", "running", 10));
    await controller.stop();

    expect(cancel.mock.calls).toEqual([["thread-1", "run-2"]]);
    await controller.dispose();
  });

  it("cancels the one run respondAll() started", async () => {
    const { controller, cancel, emit } = setup();
    await controller.hydrationPromise;

    await controller.respondAll({
      "int-1": { approved: true },
      "int-2": { approved: false },
    });
    emit(runLifecycleEvent("run-2", "running", 10));
    await controller.stop();

    expect(cancel.mock.calls).toEqual([["thread-1", "run-2"]]);
    await controller.dispose();
  });

  it("cancels the resumed run once it starts when stop() came first", async () => {
    const { controller, cancel, emit } = setup();
    await controller.hydrationPromise;

    await controller.respond({ approved: true }, { interruptId: "int-1" });
    await controller.stop();
    expect(cancel).not.toHaveBeenCalled();

    emit(runLifecycleEvent("run-2", "running", 10));
    emit(runLifecycleEvent("run-2", "interrupted", 11));
    emit(runLifecycleEvent("run-3", "running", 12));

    await waitForExpectation(() => {
      expect(cancel.mock.calls).toEqual([["thread-1", "run-2"]]);
    });
    await controller.dispose();
  });

  it("shows again the interrupt the stopped run left waiting", async () => {
    const { controller, emit } = setup();
    await controller.hydrationPromise;
    const shownIds = () =>
      controller.rootStore.getSnapshot().interrupts.map((i) => i.id);

    await controller.respond({ approved: true }, { interruptId: "int-1" });
    expect(shownIds()).toEqual(["int-2"]);
    emit(runLifecycleEvent("run-2", "running", 10));
    await controller.stop();
    emit(runLifecycleEvent("run-2", "interrupted", 11));

    await waitForExpectation(() => {
      expect(shownIds()).toEqual(["int-1", "int-2"]);
    });
    await controller.dispose();
  });

  it("ignores another run's lifecycle while the resumed run runs", async () => {
    const { controller, cancel, emit } = setup();
    await controller.hydrationPromise;

    await controller.respond({ approved: true }, { interruptId: "int-1" });
    emit(runLifecycleEvent("run-2", "running", 10));
    emit(runLifecycleEvent("run-1", "interrupted", 11));
    await controller.stop();

    expect(cancel.mock.calls).toEqual([["thread-1", "run-2"]]);
    await controller.dispose();
  });

  it("does not cancel a later run after the resume ended without running", async () => {
    const { controller, cancel, emit } = setup();
    await controller.hydrationPromise;

    await controller.respond({ approved: true }, { interruptId: "int-1" });
    emit(runLifecycleEvent("run-2", "failed", 10));
    await controller.stop();
    emit(runLifecycleEvent("run-3", "running", 11));

    expect(cancel).not.toHaveBeenCalled();
    await controller.dispose();
  });

  it("cancels nothing when no run was resumed", async () => {
    const { controller, cancel, emit } = setup();
    await controller.hydrationPromise;

    await controller.stop();
    emit(runLifecycleEvent("run-2", "running", 10));

    expect(cancel).not.toHaveBeenCalled();
    await controller.dispose();
  });

  it("does not cancel a resumed run that already ended", async () => {
    const { controller, cancel, emit } = setup();
    await controller.hydrationPromise;

    await controller.respond({ approved: true }, { interruptId: "int-1" });
    emit(runLifecycleEvent("run-2", "running", 10));
    emit(runLifecycleEvent("run-2", "completed", 11));
    await controller.stop();
    emit(runLifecycleEvent("run-3", "running", 12));

    expect(cancel).not.toHaveBeenCalled();
    await controller.dispose();
  });

  it("does not cancel a later run after input.respond failed", async () => {
    const { controller, cancel, emit } = setup(
      vi.fn(async () => {
        throw new Error("offline");
      })
    );
    await controller.hydrationPromise;

    await expect(
      controller.respond({ approved: true }, { interruptId: "int-1" })
    ).rejects.toThrow("offline");
    await controller.stop();
    emit(runLifecycleEvent("run-3", "running", 10));

    expect(cancel).not.toHaveBeenCalled();
    await controller.dispose();
  });

  it("cancels nothing when input.respond fails after stop()", async () => {
    let rejectRespond!: (error: Error) => void;
    const { controller, cancel, emit } = setup(
      vi.fn(
        () =>
          new Promise<undefined>((_, reject) => {
            rejectRespond = reject;
          })
      )
    );
    await controller.hydrationPromise;

    const responding = controller.respond(
      { approved: true },
      { interruptId: "int-1" }
    );
    await controller.stop();
    rejectRespond(new Error("offline"));
    await expect(responding).rejects.toThrow("offline");
    emit(runLifecycleEvent("run-3", "running", 10));

    expect(cancel).not.toHaveBeenCalled();
    await controller.dispose();
  });

  it("does not take the run submit() starts for the stopped resume", async () => {
    const { controller, cancel, emit } = setup();
    await controller.hydrationPromise;

    await controller.respond({ approved: true }, { interruptId: "int-1" });
    await controller.stop();
    const submitting = controller.submit(
      { messages: [] },
      { multitaskStrategy: "interrupt" }
    );
    await waitForExpectation(() => {
      expect(controller.getThread()?.submitRun).toHaveBeenCalled();
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    emit(runLifecycleEvent("run-5", "running", 10));

    expect(cancel).not.toHaveBeenCalled();
    await controller.dispose();
    await submitting;
  });

  it("does not take the run submit() starts for the stopped resume before run.start answers", async () => {
    const { controller, cancel, emit } = setup();
    await controller.hydrationPromise;
    let answerRunStart!: (result: { run_id: string }) => void;
    vi.mocked(controller.getThread()!.submitRun).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answerRunStart = resolve;
        }) as never
    );

    await controller.respond({ approved: true }, { interruptId: "int-1" });
    await controller.stop();
    const submitting = controller.submit(
      { messages: [] },
      { multitaskStrategy: "interrupt" }
    );
    await waitForExpectation(() => {
      expect(controller.getThread()?.submitRun).toHaveBeenCalled();
    });
    emit(runLifecycleEvent("run-5", "running", 10));
    answerRunStart({ run_id: "run-5" });

    expect(cancel).not.toHaveBeenCalled();
    await controller.dispose();
    await submitting;
  });

  it("keeps the resumed run going on disconnect()", async () => {
    const { controller, cancel, emit } = setup();
    await controller.hydrationPromise;

    await controller.respond({ approved: true }, { interruptId: "int-1" });
    await controller.disconnect();
    emit(runLifecycleEvent("run-2", "running", 10));

    expect(cancel).not.toHaveBeenCalled();
    await controller.dispose();
  });

  it("does not cancel a run on the next thread", async () => {
    const { controller, cancel, emit } = setup();
    await controller.hydrationPromise;

    await controller.respond({ approved: true }, { interruptId: "int-1" });
    await controller.stop();
    await controller.hydrate("thread-2");
    emit(runLifecycleEvent("run-9", "running", 10));

    expect(cancel).not.toHaveBeenCalled();
    await controller.dispose();
  });
});

describe("StreamController same-thread hydrate()", () => {
  const busy = { values: {}, next: ["agent"], tasks: [] };
  const idle = { values: {}, next: [], tasks: [] };
  const parked = {
    values: {},
    next: ["agent"],
    tasks: [{ interrupts: [{ id: "int-9", value: {} }] }],
  };

  function setup(initialState: unknown) {
    const onEventListeners = new Set<(event: Event) => void>();
    const onErrorListeners = new Set<(error: Error) => void>();
    const subscriptions: ReturnType<typeof makePushableSubscription>[] = [];
    const thread = {
      subscribe: vi.fn(async () => {
        const subscription = makePushableSubscription();
        subscriptions.push(subscription);
        return subscription;
      }),
      onError: vi.fn((listener: (error: Error) => void) => {
        onErrorListeners.add(listener);
        return () => onErrorListeners.delete(listener);
      }),
      onEvent: vi.fn((listener: (event: Event) => void) => {
        onEventListeners.add(listener);
        return () => onEventListeners.delete(listener);
      }),
      close: vi.fn(async () => undefined),
      ordering: {},
      interrupts: [],
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const getState = vi.fn(async () => initialState);
    const controller = new StreamController<State>({
      assistantId: "agent",
      client: { threads: { getState, stream: () => thread } } as never,
      threadId: "thread-1",
    });
    const deliver = (...events: Event[]) => {
      for (const event of events) {
        for (const listener of [...onEventListeners]) listener(event);
        subscriptions.at(-1)?.push(event);
      }
    };
    const dropStream = () => {
      for (const listener of [...onErrorListeners]) {
        listener(new Error("reconnect attempts exhausted"));
      }
    };
    const snapshot = () => controller.rootStore.getSnapshot();
    return {
      controller,
      thread,
      subscriptions,
      getState,
      deliver,
      dropStream,
      snapshot,
      onEventListeners,
    };
  }

  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

  it("follows the run to its end on a reopened stream whose seqs start over", async () => {
    const h = setup(busy);
    await h.controller.hydrationPromise;
    h.deliver(runLifecycleEvent("run-1", "running", 300));
    await settle();
    h.dropStream();
    await settle();

    await h.controller.hydrate("thread-1");
    await h.controller.hydrate("thread-1");
    h.getState.mockResolvedValue(parked);
    h.deliver(
      runLifecycleEvent("run-1", "running", 5),
      inputRequestedEvent("int-9", {}, [], 6),
      runLifecycleEvent("run-1", "interrupted", 7)
    );

    await waitForExpectation(() => {
      expect(h.snapshot().isLoading).toBe(false);
      expect(h.snapshot().interrupts.map((i) => i.id)).toEqual(["int-9"]);
    }, 1_000);
    expect(h.subscriptions).toHaveLength(2);
    expect(h.subscriptions[0].close).toHaveBeenCalled();
    expect(h.onEventListeners.size).toBe(1);
    await h.controller.dispose();
  });

  it("stays idle when the run ended while it read the state", async () => {
    const h = setup(busy);
    await h.controller.hydrationPromise;
    h.deliver(runLifecycleEvent("run-1", "running", 10));
    expect(h.snapshot().isLoading).toBe(true);

    let resolveState!: (state: unknown) => void;
    h.getState.mockImplementationOnce(
      () => new Promise((resolve) => (resolveState = resolve))
    );
    const hydrating = h.controller.hydrate("thread-1");
    h.deliver(runLifecycleEvent("run-1", "completed", 11));
    await settle();
    resolveState(busy);
    await hydrating;
    await settle();

    expect(h.snapshot().isLoading).toBe(false);
    await h.controller.dispose();
  });

  it("starts the stream when an idle thread became busy", async () => {
    const h = setup(idle);
    await h.controller.hydrationPromise;
    expect(h.thread.subscribe).not.toHaveBeenCalled();

    h.getState.mockResolvedValue(busy);
    await h.controller.hydrate("thread-1");
    expect(h.thread.subscribe).toHaveBeenCalledTimes(1);
    expect(h.thread.startLifecycleWatcher).toHaveBeenCalled();
    expect(h.snapshot().isLoading).toBe(true);

    h.deliver(
      runLifecycleEvent("run-1", "running", 1),
      runLifecycleEvent("run-1", "completed", 2)
    );
    await waitForExpectation(() => {
      expect(h.snapshot().isLoading).toBe(false);
    });
    await h.controller.dispose();
  });

  it("keeps isLoading steady while a reopened stream replays earlier runs", async () => {
    const h = setup(busy);
    await h.controller.hydrationPromise;
    h.deliver(
      runLifecycleEvent("run-0", "running", 1),
      runLifecycleEvent("run-0", "completed", 2),
      runLifecycleEvent("run-1", "running", 3)
    );
    await settle();
    h.dropStream();
    await settle();

    await h.controller.hydrate("thread-1");
    const seen: boolean[] = [h.snapshot().isLoading];
    const unsubscribe = h.controller.rootStore.subscribe(() => {
      const { isLoading } = h.snapshot();
      if (seen.at(-1) !== isLoading) seen.push(isLoading);
    });
    h.deliver(
      runLifecycleEvent("run-0", "running", 1),
      runLifecycleEvent("run-0", "completed", 2)
    );
    await settle();
    h.deliver(runLifecycleEvent("run-1", "running", 3));
    await settle();
    h.deliver(runLifecycleEvent("run-1", "completed", 4));
    await settle();

    expect(seen).toEqual([true, false]);
    unsubscribe();
    await h.controller.dispose();
  });

  const seeded = [
    { type: "human", id: "human-1", content: "hi" },
    { type: "ai", id: "ai-1", content: "Hello there." },
  ];
  const running = {
    ...busy,
    values: { messages: seeded },
    checkpoint: { checkpoint_id: "cp-3" },
    metadata: { step: 3 },
  };
  const texts = (h: ReturnType<typeof setup>) =>
    h.snapshot().messages.map((message) => (message as { text?: string }).text);

  it.each([
    { label: "opened while running", first: running },
    {
      label: "opened idle",
      first: {
        ...idle,
        values: { messages: seeded.slice(0, 1) },
        checkpoint: { checkpoint_id: "cp-1" },
        metadata: { step: 1 },
      },
    },
  ])(
    "keeps the seeded messages while the stream replays the run, $label",
    async ({ first }) => {
      const h = setup(first);
      await h.controller.hydrationPromise;
      h.getState.mockResolvedValue(running);
      await h.controller.hydrate("thread-1");

      h.deliver(
        runLifecycleEvent("run-1", "running", 1),
        checkpointsEvent(2, 2),
        valuesEvent(seeded.slice(0, 1), 3),
        messageStartEvent("ai-1", 4),
        messageDeltaEvent(5, "Hel")
      );
      await settle();

      expect(texts(h)).toEqual(["hi", "Hello there."]);
      await h.controller.dispose();
    }
  );

  it("shows the seeded messages by the time isLoading turns on", async () => {
    const h = setup(running);
    let textsWhenLoading: unknown;
    h.controller.rootStore.subscribe(() => {
      if (h.snapshot().isLoading && textsWhenLoading === undefined) {
        textsWhenLoading = texts(h);
      }
    });
    await h.controller.hydrationPromise;

    expect(textsWhenLoading).toEqual(["hi", "Hello there."]);
    await h.controller.dispose();
  });

  it("starts fresh on another thread after the stream dropped", async () => {
    const h = setup(busy);
    await h.controller.hydrationPromise;
    h.deliver(runLifecycleEvent("run-1", "running", 300));
    await settle();
    h.dropStream();
    await settle();

    await h.controller.hydrate("thread-2");
    h.deliver(
      runLifecycleEvent("run-7", "running", 1),
      runLifecycleEvent("run-7", "completed", 2)
    );
    await waitForExpectation(() => {
      expect(h.snapshot().isLoading).toBe(false);
    });
    expect(h.subscriptions).toHaveLength(2);

    await h.controller.hydrate(null);
    expect(h.snapshot().isLoading).toBe(false);
    expect(h.onEventListeners.size).toBe(0);
    await h.controller.dispose();
  });

  it("opens no stream and stays idle after the run completed", async () => {
    const h = setup(idle);
    await h.controller.hydrationPromise;

    await h.controller.hydrate("thread-1");

    expect(h.thread.subscribe).not.toHaveBeenCalled();
    expect(h.snapshot().isLoading).toBe(false);
    await h.controller.dispose();
  });

  it("shows the interrupt and stays idle after the run paused", async () => {
    const h = setup(busy);
    await h.controller.hydrationPromise;
    h.deliver(runLifecycleEvent("run-1", "running", 10));
    h.getState.mockResolvedValue(parked);
    h.deliver(
      inputRequestedEvent("int-9", {}, [], 11),
      runLifecycleEvent("run-1", "interrupted", 12)
    );
    await waitForExpectation(() => {
      expect(h.snapshot().isLoading).toBe(false);
    }, 1_000);

    await h.controller.hydrate("thread-1");
    await settle();

    expect(h.snapshot().isLoading).toBe(false);
    expect(h.snapshot().interrupts.map((i) => i.id)).toEqual(["int-9"]);
    expect(h.thread.subscribe).toHaveBeenCalledTimes(1);
    await h.controller.dispose();
  });
});

describe("StreamController stateKeys", () => {
  const HOOK_FIELDS = [
    "next",
    "tasks",
    "checkpoint",
    "parent_checkpoint",
    "created_at",
    "metadata",
  ];

  function setup(
    options: {
      stateKeys?: string[];
      messagesKey?: string;
      transport?: unknown;
    } = {},
    state: unknown = {
      values: { messages: [], todos: [], files: {} },
      next: [],
      tasks: [],
    }
  ) {
    const onEventListeners = new Set<(event: Event) => void>();
    const subscriptions: ReturnType<typeof makePushableSubscription>[] = [];
    const thread = {
      subscribe: vi.fn(async () => {
        const subscription = makePushableSubscription();
        subscriptions.push(subscription);
        return subscription;
      }),
      onError: vi.fn(() => vi.fn()),
      onEvent: vi.fn((listener: (event: Event) => void) => {
        onEventListeners.add(listener);
        return () => onEventListeners.delete(listener);
      }),
      close: vi.fn(async () => undefined),
      ordering: {},
      interrupts: [],
      submitRun: vi.fn(() => new Promise(() => undefined)),
      startLifecycleWatcher: vi.fn(() => undefined),
    } as unknown as ThreadStream;
    const getState = vi.fn(async (..._args: unknown[]) => state);
    const getHistory = vi.fn(async (..._args: unknown[]) => []);
    const controller = new StreamController<Record<string, unknown>>({
      assistantId: "agent",
      client: {
        threads: { getState, getHistory, stream: () => thread },
      } as never,
      threadId: "thread-1",
      ...(options as object),
    });
    const deliver = (...events: Event[]) => {
      for (const event of events) {
        for (const listener of [...onEventListeners]) listener(event);
        subscriptions.at(-1)?.push(event);
      }
    };
    const snapshot = () => controller.rootStore.getSnapshot();
    return { controller, getState, getHistory, deliver, snapshot };
  }

  it("asks for the hook's fields and the listed keys plus messages", async () => {
    const h = setup({ stateKeys: ["todos"] });
    await h.controller.hydrationPromise;

    expect(h.getState).toHaveBeenCalledTimes(1);
    const [threadId, checkpoint, options] = h.getState.mock.calls[0];
    expect(threadId).toBe("thread-1");
    expect(checkpoint).toBeUndefined();
    const { select } = options as { select: string[] };
    expect(new Set(select)).toEqual(
      new Set([...HOOK_FIELDS, "values.todos", "values.messages"])
    );
    expect(select).toHaveLength(HOOK_FIELDS.length + 2);
    await h.controller.dispose();
  });

  it("sends no select and exposes full values when unset", async () => {
    const h = setup();
    await h.controller.hydrationPromise;

    expect(h.getState).toHaveBeenCalledWith("thread-1");
    expect(h.getState.mock.calls[0]).toHaveLength(1);
    expect(Object.keys(h.snapshot().values).sort()).toEqual([
      "files",
      "messages",
      "todos",
    ]);
    await h.controller.dispose();
  });

  it("asks for a custom messagesKey instead of messages", async () => {
    const h = setup({ stateKeys: ["todos"], messagesKey: "history" });
    await h.controller.hydrationPromise;

    const { select } = h.getState.mock.calls[0][2] as { select: string[] };
    expect(select).toContain("values.history");
    expect(select).toContain("values.todos");
    expect(select).not.toContain("values.messages");
    await h.controller.dispose();
  });

  it("asks for only the messages key when stateKeys is empty", async () => {
    const h = setup({ stateKeys: [] });
    await h.controller.hydrationPromise;

    const { select } = h.getState.mock.calls[0][2] as { select: string[] };
    expect(select.filter((field) => field.startsWith("values"))).toEqual([
      "values.messages",
    ]);
    await h.controller.dispose();
  });

  it("lists the messages key once when stateKeys names it", async () => {
    const h = setup({ stateKeys: ["messages", "todos"] });
    await h.controller.hydrationPromise;

    const { select } = h.getState.mock.calls[0][2] as { select: string[] };
    expect(select.filter((field) => field === "values.messages")).toHaveLength(
      1
    );
    await h.controller.dispose();
  });

  it("passes select to a custom transport's getState", async () => {
    const transportGetState = vi.fn(async (..._args: unknown[]) => ({
      values: { messages: [], todos: [] },
      next: [],
      tasks: [],
    }));
    const h = setup({
      stateKeys: ["todos"],
      transport: { getState: transportGetState },
    });
    await h.controller.hydrationPromise;

    expect(h.getState).not.toHaveBeenCalled();
    const { select } = transportGetState.mock.calls[0][0] as {
      select: string[];
    };
    expect(new Set(select)).toEqual(
      new Set([...HOOK_FIELDS, "values.todos", "values.messages"])
    );
    await h.controller.dispose();
  });

  it("keeps only the selected keys when the server ignores select", async () => {
    const h = setup({ stateKeys: ["todos"] });
    await h.controller.hydrationPromise;

    expect(Object.keys(h.snapshot().values).sort()).toEqual([
      "messages",
      "todos",
    ]);
    await h.controller.dispose();
  });

  it("keeps only the selected keys from values streamed during a run", async () => {
    const h = setup(
      { stateKeys: ["todos"] },
      { values: { messages: [], todos: [] }, next: ["agent"], tasks: [] }
    );
    await h.controller.hydrationPromise;

    h.deliver({
      type: "event",
      event_id: "values-1",
      seq: 1,
      method: "values",
      params: {
        namespace: [],
        timestamp: 0,
        data: {
          messages: [{ id: "m1", type: "ai", content: "hi" }],
          todos: [{ content: "write tests" }],
          files: { "a.txt": "a" },
        },
      },
    } as Event);

    await waitForExpectation(() => {
      expect(h.snapshot().values.todos).toEqual([{ content: "write tests" }]);
    });
    expect(Object.keys(h.snapshot().values).sort()).toEqual([
      "messages",
      "todos",
    ]);
    expect(h.snapshot().messages.map((m) => m.id)).toEqual(["m1"]);
    await h.controller.dispose();
  });

  it("seeds interrupts and branch points from a selected state", async () => {
    // Only what a server honouring `select` returns.
    const h = setup(
      { stateKeys: [] },
      {
        values: { messages: [{ id: "m1", type: "human", content: "hi" }] },
        next: ["ask"],
        tasks: [{ interrupts: [{ id: "int-1", value: { question: "ok?" } }] }],
        checkpoint: { checkpoint_id: "cp-2" },
        parent_checkpoint: { checkpoint_id: "cp-1" },
        metadata: { step: 2 },
        created_at: "2026-11-13T00:00:00Z",
      }
    );
    await h.controller.hydrationPromise;

    expect(h.snapshot().interrupts.map((i) => i.id)).toEqual(["int-1"]);
    expect(h.snapshot().isLoading).toBe(false);
    expect(
      h.controller.messageMetadataStore.getSnapshot().get("m1")
        ?.parentCheckpointId
    ).toBe("cp-1");
    await h.controller.dispose();
  });

  it("seeds isLoading from a selected state of a running thread", async () => {
    const h = setup(
      { stateKeys: [] },
      { values: { messages: [] }, next: ["agent"], tasks: [] }
    );
    await h.controller.hydrationPromise;

    expect(h.snapshot().isLoading).toBe(true);
    await h.controller.dispose();
  });

  it("keeps the lean history read for subagent discovery", async () => {
    const h = setup({ stateKeys: ["todos"] });
    await h.controller.hydrationPromise;

    await waitForExpectation(() => {
      expect(h.getHistory).toHaveBeenCalledWith(
        "thread-1",
        expect.objectContaining({ select: ["checkpoint", "tasks"] })
      );
    });
    await h.controller.dispose();
  });

  it("leaves unselected input keys out of optimistic values", async () => {
    const h = setup({ stateKeys: ["todos"] });
    await h.controller.hydrationPromise;

    const submitted = h.controller.submit({
      todos: [{ content: "draft" }],
      files: { "a.txt": "a" },
    });

    expect(h.snapshot().values.todos).toEqual([{ content: "draft" }]);
    expect(h.snapshot().values).not.toHaveProperty("files");
    await h.controller.dispose();
    await submitted.catch(() => undefined);
  });

  it("hydrates from a custom transport that ignores select", async () => {
    const transportGetState = vi.fn(async () => ({
      values: {
        messages: [{ id: "m1", type: "human", content: "hi" }],
        todos: [],
        files: { "a.txt": "a" },
      },
      next: [],
      tasks: [],
    }));
    const h = setup({
      stateKeys: ["todos"],
      transport: { getState: transportGetState },
    });
    await h.controller.hydrationPromise;

    expect(h.snapshot().messages.map((m) => m.id)).toEqual(["m1"]);
    expect(Object.keys(h.snapshot().values).sort()).toEqual([
      "messages",
      "todos",
    ]);
    await h.controller.dispose();
  });

  it("calls a custom transport's getState with no arguments when unset", async () => {
    const transportGetState = vi.fn(async (..._args: unknown[]) => ({
      values: { messages: [] },
      next: [],
      tasks: [],
    }));
    const h = setup({ transport: { getState: transportGetState } });
    await h.controller.hydrationPromise;

    expect(transportGetState.mock.calls[0]).toHaveLength(0);
    await h.controller.dispose();
  });
});
