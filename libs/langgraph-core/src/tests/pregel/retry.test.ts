/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  describe,
  it,
  expect,
  vi,
  beforeEach,
  afterEach,
} from "vitest";
import { _runWithRetry } from "../../pregel/retry.js";
import type { PregelExecutableTask } from "../../pregel/types.js";
import { Annotation, START, StateGraph } from "../../web.js";

function makeTask(
  invoke: ReturnType<typeof vi.fn>,
  retryPolicy: NonNullable<PregelExecutableTask<string, string>["retry_policy"]>
): PregelExecutableTask<string, string> {
  return {
    id: "task-1",
    name: "test_node",
    input: {},
    proc: { invoke } as any,
    writes: [],
    writers: [],
    triggers: [],
    retry_policy: retryPolicy,
  };
}

describe("_runWithRetry", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each(["attempt", "backoff"])(
    "skips the retry when aborted during the %s",
    async (phase) => {
      const controller = new AbortController();
      const log = vi.spyOn(console, "log").mockImplementation(() => {});
      const failure = new Error("transient");
      const invoke = vi.fn().mockRejectedValue(failure);
      const task = makeTask(invoke, {
        initialInterval: 10_000,
        jitter: false,
        retryOn: () => true,
      });

      const run = _runWithRetry(task, undefined, undefined, controller.signal);
      if (phase === "backoff") {
        await vi.advanceTimersByTimeAsync(0);
        expect(vi.getTimerCount()).toBe(1);
      }
      controller.abort();

      await vi.advanceTimersByTimeAsync(0);
      expect(vi.getTimerCount()).toBe(0);
      const { error, signalAborted } = await run;
      expect(error).toBe(failure);
      expect(signalAborted).toBe(true);
      expect(invoke).toHaveBeenCalledTimes(1);
      expect(log).not.toHaveBeenCalled();
    }
  );

  it("reports a sibling failure without waiting for another node's backoff", async () => {
    const failure = new Error("sibling failed");
    let failSibling!: () => void;
    const retryStarted = new Promise<void>((resolve) => {
      failSibling = resolve;
    });
    const graph = new StateGraph(Annotation.Root({ value: Annotation<number> }))
      .addNode(
        "retrying",
        () => {
          throw new Error("transient");
        },
        {
          retryPolicy: {
            initialInterval: 128_000,
            jitter: false,
            retryOn: () => {
              failSibling();
              return true;
            },
          },
        }
      )
      .addNode("failing", async () => {
        await retryStarted;
        throw failure;
      })
      .addEdge(START, "retrying")
      .addEdge(START, "failing")
      .compile();

    const onError = vi.fn();
    const run = graph.invoke({ value: 0 }).catch(onError);
    await vi.advanceTimersByTimeAsync(0);
    expect(onError.mock.calls[0]?.[0]).toBe(failure);
    await run;
  });

  it("uses backoff: initial * backoff^(attempts - 1)", async () => {
    const invoke = vi
      .fn()
      .mockRejectedValueOnce(new Error("fail 1"))
      .mockRejectedValueOnce(new Error("fail 2"))
      .mockResolvedValueOnce("ok");

    const sleepSpy = vi.spyOn(globalThis, "setTimeout");

    const task = makeTask(invoke, {
      maxAttempts: 3,
      initialInterval: 10,
      backoffFactor: 2,
      jitter: false,
      retryOn: () => true,
      logWarning: false,
    });

    const resultPromise = _runWithRetry(task);
    await vi.runAllTimersAsync();
    const { result, error } = await resultPromise;

    expect(error).toBeUndefined();
    expect(result).toBe("ok");
    expect(invoke).toHaveBeenCalledTimes(3);

    const sleepDelays = sleepSpy.mock.calls.map((call) => call[1]);
    expect(sleepDelays).toEqual([10, 20]);
  });

  it("applies jitter: interval + uniform(0, 1s) in ms", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0.05);

    const invoke = vi
      .fn()
      .mockRejectedValueOnce(new Error("fail"))
      .mockResolvedValueOnce("ok");

    const sleepSpy = vi.spyOn(globalThis, "setTimeout");

    const task = makeTask(invoke, {
      maxAttempts: 2,
      initialInterval: 10,
      jitter: true,
      retryOn: () => true,
      logWarning: false,
    });

    const resultPromise = _runWithRetry(task);
    await vi.runAllTimersAsync();
    await resultPromise;

    const sleepDelays = sleepSpy.mock.calls.map((call) => call[1]);
    expect(sleepDelays).toEqual([60]);
  });
});
