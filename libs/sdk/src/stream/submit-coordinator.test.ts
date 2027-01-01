import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  EMPTY_QUEUE,
  SubmitCoordinator,
  type SubmissionQueueSnapshot,
  type TerminalResult,
} from "./submit-coordinator.js";
import { isUnknownInterruptError } from "./refusal.js";
import { StreamStore } from "../ui/store.js";
import { queueTask } from "../ui/utils.js";
import type { ThreadStream } from "../client/stream/index.js";
import type {
  RootSnapshot,
  RunExecutionReason,
  StreamControllerOptions,
} from "./types.js";
import type { OptimisticHandle } from "../ui/optimistic-input.js";

interface State {
  count?: number;
}

interface TerminalControl {
  resolve: (result?: Partial<TerminalResult> & { event?: string }) => void;
  reject: (error: unknown) => void;
  signal: AbortSignal;
}

interface Harness {
  coordinator: SubmitCoordinator<State>;
  rootStore: StreamStore<RootSnapshot<State, unknown>>;
  queueStore: StreamStore<SubmissionQueueSnapshot<State>>;
  thread: ThreadStream;
  submitRun: ReturnType<typeof vi.fn>;
  respondInput: ReturnType<typeof vi.fn>;
  resolveSubmit: (result?: { run_id?: string }) => void;
  rejectSubmit: (error: unknown) => void;
  resolveTerminal: (
    result?: Partial<TerminalResult> & { event?: string }
  ) => void;
  rejectTerminal: (error: unknown) => void;
  /**
   * Resolved when an `awaitNextTerminal` is registered. Lets tests
   * sequence the dispatch / terminal race deterministically.
   */
  terminalRegistered: () => Promise<TerminalControl>;
  /** Probe the most recent terminal control object. */
  currentTerminal: () => TerminalControl | undefined;
  setDisposed: (value: boolean) => void;
  options: StreamControllerOptions<State>;
  hydrate: ReturnType<typeof vi.fn>;
  ensureThread: ReturnType<typeof vi.fn>;
  startDeferredRootPump: ReturnType<typeof vi.fn>;
  abandonDeferredRootPump: ReturnType<typeof vi.fn>;
  forgetSelfCreatedThreadId: ReturnType<typeof vi.fn>;
  onRunStart: ReturnType<typeof vi.fn>;
  onRunCreated: ReturnType<typeof vi.fn>;
  onRunCompleted: ReturnType<typeof vi.fn>;
  onRunEnd: ReturnType<typeof vi.fn>;
  rememberSelfCreatedThreadId: ReturnType<typeof vi.fn>;
  isSelfCreatedThreadId: ReturnType<typeof vi.fn>;
  selfCreatedThreadIds: Set<string>;
  setCurrentThreadId: ReturnType<typeof vi.fn>;
  threadIds: string[];
  setThreadId: (id: string | null) => void;
}

function makeRootStore(): StreamStore<RootSnapshot<State, unknown>> {
  return new StreamStore<RootSnapshot<State, unknown>>({
    values: { count: 0 },
    messages: [],
    toolCalls: [],
    interrupts: [],
    interrupt: undefined,
    isLoading: false,
    isThreadLoading: false,
    error: undefined,
    threadId: "thread-1",
  });
}

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface OptimisticOverrides {
  beginOptimistic?: (
    input: unknown
  ) => { dispatchInput: unknown; handle: OptimisticHandle } | undefined;
  settleOptimistic?: (
    handle: OptimisticHandle,
    event: "completed" | "failed" | "interrupted" | "aborted"
  ) => void;
}

function makeHarness(
  initial: { threadId?: string | null } = {},
  optimistic: OptimisticOverrides = {},
  optionsOverride: Partial<StreamControllerOptions<State>> = {}
): Harness {
  const rootStore = makeRootStore();
  const queueStore = new StreamStore<SubmissionQueueSnapshot<State>>(
    EMPTY_QUEUE as SubmissionQueueSnapshot<State>
  );

  const submitDeferreds: Array<ReturnType<typeof deferred<{ run_id?: string }>>> = [];
  const submitRun = vi.fn(() => {
    const d = deferred<{ run_id?: string }>();
    submitDeferreds.push(d);
    return d.promise;
  });
  const respondInput = vi.fn(async () => undefined);

  const thread = {
    submitRun,
    respondInput,
    // Stub so AgentServerQueueAdapter's subscription doesn't throw. Each
    // call returns its own spy so tests can assert it was unsubscribed.
    onEvent: vi.fn(() => vi.fn()),
  } as unknown as ThreadStream;

  let disposed = false;
  let currentThreadId: string | null =
    "threadId" in initial ? initial.threadId ?? null : "thread-1";

  let terminalControl: TerminalControl | undefined;
  let terminalRegisteredDeferred = deferred<TerminalControl>();
  const awaitNextTerminal = vi.fn((signal: AbortSignal) => {
    const d = deferred<TerminalResult>();
    const control: TerminalControl = {
      resolve: (result) =>
        d.resolve({
          event: (result?.event as TerminalResult["event"] | undefined) ??
            "completed",
          ...(result?.error != null ? { error: result.error } : {}),
          ...(result?.code != null ? { code: result.code } : {}),
          ...(result?.refusal != null ? { refusal: result.refusal } : {}),
        }),
      reject: (error) => d.reject(error),
      signal,
    };
    terminalControl = control;
    terminalRegisteredDeferred.resolve(control);
    signal.addEventListener("abort", () =>
      d.resolve({ event: "aborted" })
    );
    return d.promise;
  });

  const hydrate = vi.fn(async (id?: string | null) => {
    currentThreadId = id ?? null;
  });
  const ensureThread = vi.fn((_id: string, _deferRootPump?: boolean) => thread);
  const startDeferredRootPump = vi.fn(() => undefined);
  const abandonDeferredRootPump = vi.fn(() => undefined);
  const setCurrentThreadId = vi.fn((id: string | null) => {
    currentThreadId = id;
  });
  const selfCreatedThreadIds = new Set<string>();
  const rememberSelfCreatedThreadId = vi.fn((threadId: string) => {
    selfCreatedThreadIds.add(threadId);
  });
  const isSelfCreatedThreadId = vi.fn((threadId: string) =>
    selfCreatedThreadIds.has(threadId)
  );
  const forgetSelfCreatedThreadId = vi.fn((threadId: string) => {
    selfCreatedThreadIds.delete(threadId);
  });
  const onRunStart = vi.fn(() => undefined);
  const onRunCreated = vi.fn(() => undefined);
  const onRunCompleted = vi.fn(
    (_reason: RunExecutionReason, _runId?: string) => undefined
  );
  const onRunEnd = vi.fn(() => undefined);

  const onCreated = vi.fn();
  const onThreadId = vi.fn();

  const options: StreamControllerOptions<State> = {
    assistantId: "assistant-1",
    client: {} as never,
    threadId: initial.threadId ?? null,
    onCreated,
    onThreadId,
    ...optionsOverride,
  };

  const coordinator = new SubmitCoordinator<State>({
    options,
    rootStore,
    queueStore,
    getDisposed: () => disposed,
    getCurrentThreadId: () => currentThreadId,
    setCurrentThreadId,
    rememberSelfCreatedThreadId,
    isSelfCreatedThreadId,
    forgetSelfCreatedThreadId,
    hydrate,
    ensureThread,
    startDeferredRootPump,
    abandonDeferredRootPump,
    waitForRootPumpReady: () => Promise.resolve(),
    awaitNextTerminal,
    awaitResumedRunTerminal: awaitNextTerminal,
    onRunStart,
    onRunCreated,
    onRunCompleted,
    onRunEnd,
    beginOptimistic: optimistic.beginOptimistic,
    settleOptimistic: optimistic.settleOptimistic,
  });

  return {
    coordinator,
    rootStore,
    queueStore,
    thread,
    submitRun,
    respondInput,
    resolveSubmit: (result = { run_id: "run-1" }) => {
      const d = submitDeferreds.shift();
      if (!d) throw new Error("no pending submitRun call");
      d.resolve(result);
    },
    rejectSubmit: (error: unknown) => {
      const d = submitDeferreds.shift();
      if (!d) throw new Error("no pending submitRun call");
      d.reject(error);
    },
    resolveTerminal: (result) => {
      terminalControl?.resolve(result);
    },
    rejectTerminal: (error) => {
      terminalControl?.reject(error);
    },
    terminalRegistered: () => terminalRegisteredDeferred.promise,
    currentTerminal: () => terminalControl,
    setDisposed: (value) => {
      disposed = value;
    },
    options,
    hydrate,
    ensureThread,
    startDeferredRootPump,
    abandonDeferredRootPump,
    forgetSelfCreatedThreadId,
    onRunStart,
    onRunCreated,
    onRunCompleted,
    onRunEnd,
    rememberSelfCreatedThreadId,
    isSelfCreatedThreadId,
    selfCreatedThreadIds,
    setCurrentThreadId,
    threadIds: [],
    setThreadId: (id) => {
      currentThreadId = id;
      // Reset the deferred so the next submit's terminal can be awaited.
      terminalRegisteredDeferred = deferred<TerminalControl>();
    },
  };
}

const nextTask = () => new Promise<void>((resolve) => queueTask(resolve));

async function flush(times = 3): Promise<void> {
  for (let i = 0; i < times; i += 1) {
    await Promise.resolve();
  }
}

describe("SubmitCoordinator", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  describe("optimistic wiring", () => {
    it("dispatches the optimistic dispatchInput instead of the raw input", async () => {
      const handle = { echoedIds: ["m1"], restoreKeys: [] };
      const beginOptimistic = vi.fn(() => ({
        dispatchInput: { count: 1, messages: [{ id: "m1" }] },
        handle,
      }));
      const settleOptimistic = vi.fn();
      const h = makeHarness({}, { beginOptimistic, settleOptimistic });

      const submitPromise = h.coordinator.submit({ count: 1 });
      await h.terminalRegistered();
      h.resolveSubmit({ run_id: "run-1" });
      h.resolveTerminal({ event: "completed" });
      await vi.runAllTimersAsync();
      await submitPromise;

      expect(beginOptimistic).toHaveBeenCalledWith({ count: 1 });
      expect(h.submitRun.mock.calls[0][0].input).toEqual({
        count: 1,
        messages: [{ id: "m1" }],
      });
      expect(settleOptimistic).toHaveBeenCalledWith(handle, "completed");
    });

    it("settles with 'failed' when the run fails", async () => {
      const handle = { echoedIds: ["m1"], restoreKeys: [] };
      const settleOptimistic = vi.fn();
      const h = makeHarness(
        {},
        {
          beginOptimistic: () => ({ dispatchInput: { messages: [] }, handle }),
          settleOptimistic,
        }
      );

      const submitPromise = h.coordinator.submit({ messages: [] });
      await h.terminalRegistered();
      h.resolveSubmit({ run_id: "run-1" });
      h.resolveTerminal({ event: "failed", error: "boom" });
      await vi.runAllTimersAsync();
      await submitPromise;

      expect(settleOptimistic).toHaveBeenCalledWith(handle, "failed");
    });

    it("settles the submit lifecycle when optimistic preparation throws", async () => {
      const err = new Error("malformed message entry");
      const beginOptimistic = vi.fn(() => {
        throw err;
      });
      const settleOptimistic = vi.fn();
      const onError = vi.fn();
      const h = makeHarness({}, { beginOptimistic, settleOptimistic });

      const submitPromise = h.coordinator.submit({ count: 1 }, { onError });
      await vi.runAllTimersAsync();
      await submitPromise;

      // A synchronous prep failure is surfaced like a dispatch failure…
      expect(h.rootStore.getSnapshot().error).toBe(err);
      expect(onError).toHaveBeenCalledWith(err);
      // …and the lifecycle is fully settled: not stuck loading, no run
      // dispatched, no optimistic state to reconcile.
      expect(h.rootStore.getSnapshot().isLoading).toBe(false);
      expect(h.submitRun).not.toHaveBeenCalled();
      expect(h.onRunStart).not.toHaveBeenCalled();
      expect(settleOptimistic).not.toHaveBeenCalled();
      expect(h.onRunEnd).toHaveBeenCalledTimes(1);
    });

    it("does not strand later submits behind a phantom run when prep throws", async () => {
      const beginOptimistic = vi
        .fn()
        .mockImplementationOnce(() => {
          throw new Error("malformed message entry");
        })
        .mockImplementation(() => undefined);
      const h = makeHarness({}, { beginOptimistic });

      // First submit: preparation throws before any dispatch.
      await h.coordinator.submit({ count: 1 });
      await vi.runAllTimersAsync();
      expect(h.submitRun).not.toHaveBeenCalled();

      // The abort slot must be clear, so a `reject` submit proceeds and
      // dispatches instead of seeing a phantom in-flight run.
      const second = h.coordinator.submit(
        { count: 2 },
        { multitaskStrategy: "reject" }
      );
      await h.terminalRegistered();
      expect(h.submitRun).toHaveBeenCalledTimes(1);

      h.resolveSubmit({ run_id: "run-1" });
      h.resolveTerminal({ event: "completed" });
      await vi.runAllTimersAsync();
      await expect(second).resolves.toBeUndefined();
    });

    it("does not echo an enqueued submission until it drains", async () => {
      const beginOptimistic = vi.fn(() => ({
        dispatchInput: { messages: [] },
        handle: { echoedIds: [], restoreKeys: [] },
      }));
      const h = makeHarness({}, { beginOptimistic });

      // First run in flight.
      const first = h.coordinator.submit({ count: 1 });
      await h.terminalRegistered();
      expect(beginOptimistic).toHaveBeenCalledTimes(1);

      // Enqueue behind it — must NOT echo yet.
      await h.coordinator.submit({ count: 2 }, { multitaskStrategy: "enqueue" });
      expect(beginOptimistic).toHaveBeenCalledTimes(1);

      // Finish the first run; the drained submission now echoes.
      h.resolveSubmit({ run_id: "run-1" });
      h.resolveTerminal({ event: "completed" });
      await vi.runAllTimersAsync();
      await first;
      await nextTask();

      expect(beginOptimistic).toHaveBeenCalledTimes(2);
    });
  });

  describe("submit (happy path)", () => {
    it("dispatches run.start via the thread", async () => {
      const h = makeHarness();
      const submitPromise = h.coordinator.submit({ count: 1 });
      await h.terminalRegistered();

      h.resolveSubmit({ run_id: "run-1" });
      h.resolveTerminal({ event: "completed" });
      await vi.runAllTimersAsync();
      await submitPromise;

      expect(h.submitRun).toHaveBeenCalledTimes(1);
      const call = h.submitRun.mock.calls[0][0];
      expect(call.input).toEqual({ count: 1 });
      expect(call.config?.configurable?.thread_id).toBe("thread-1");
    });

    it("flips isLoading on dispatch and back off after the terminal", async () => {
      const h = makeHarness();
      expect(h.rootStore.getSnapshot().isLoading).toBe(false);

      const submitPromise = h.coordinator.submit({ count: 1 });
      await h.terminalRegistered();
      expect(h.rootStore.getSnapshot().isLoading).toBe(true);

      h.resolveSubmit();
      h.resolveTerminal({ event: "completed" });
      await vi.runAllTimersAsync();
      await submitPromise;

      expect(h.rootStore.getSnapshot().isLoading).toBe(false);
    });

    it("notifies when a run is created with the dispatch result", async () => {
      const h = makeHarness();
      const submitPromise = h.coordinator.submit({ count: 1 });
      await h.terminalRegistered();
      h.resolveSubmit({ run_id: "run-42" });
      h.resolveTerminal({ event: "completed" });
      await vi.runAllTimersAsync();
      await submitPromise;

      expect(h.onRunCreated).toHaveBeenCalledWith("run-42");
    });

    it.each([
      ["completed", "success"],
      ["failed", "error"],
      ["interrupted", "interrupt"],
    ] as const)(
      "notifies onCompleted with reason %s -> %s",
      async (event, reason) => {
        const h = makeHarness();
        const submitPromise = h.coordinator.submit({ count: 1 });
        await h.terminalRegistered();
        h.resolveSubmit({ run_id: "run-42" });
        h.resolveTerminal({ event });
        await vi.runAllTimersAsync();
        await submitPromise;

        expect(h.onRunCompleted).toHaveBeenCalledWith(reason, "run-42");
      }
    );

    it("keeps onCreated before onCompleted for very fast runs", async () => {
      const h = makeHarness();
      const submitPromise = h.coordinator.submit({ count: 1 });
      await h.terminalRegistered();
      h.resolveTerminal({ event: "completed" });
      await vi.runAllTimersAsync();
      await submitPromise;

      expect(h.onRunCompleted).not.toHaveBeenCalled();

      h.resolveSubmit({ run_id: "run-fast" });
      await flush();

      expect(h.onRunCreated).toHaveBeenCalledWith("run-fast");
      expect(h.onRunCompleted).toHaveBeenCalledWith("success", "run-fast");
    });

    it("merges thread_id into config.configurable without losing user fields", async () => {
      const h = makeHarness();
      const submitPromise = h.coordinator.submit(
        { count: 1 },
        {
          config: {
            configurable: { user_id: "u1" },
            recursion_limit: 5,
          },
        }
      );
      await h.terminalRegistered();
      h.resolveSubmit();
      h.resolveTerminal({ event: "completed" });
      await vi.runAllTimersAsync();
      await submitPromise;

      const call = h.submitRun.mock.calls[0][0];
      expect(call.config).toEqual({
        configurable: { user_id: "u1", thread_id: "thread-1" },
        recursion_limit: 5,
      });
    });
  });

  describe("submit (error paths)", () => {
    it("captures dispatch errors into rootStore.error and onError", async () => {
      const h = makeHarness();
      const onError = vi.fn();
      const submitPromise = h.coordinator.submit({ count: 1 }, { onError });
      await h.terminalRegistered();

      const err = new Error("dispatch failed");
      h.rejectSubmit(err);
      await vi.runAllTimersAsync();
      await submitPromise;

      expect(h.rootStore.getSnapshot().error).toBe(err);
      expect(onError).toHaveBeenCalledWith(err);
      expect(h.rootStore.getSnapshot().isLoading).toBe(false);
      expect(h.onRunCreated).not.toHaveBeenCalled();
      expect(h.onRunCompleted).not.toHaveBeenCalled();
    });

    it("captures `failed` terminal events into an Error", async () => {
      const h = makeHarness();
      const onError = vi.fn();
      const submitPromise = h.coordinator.submit({ count: 1 }, { onError });
      await h.terminalRegistered();
      h.resolveSubmit();
      h.resolveTerminal({ event: "failed", error: "graph blew up" });
      await vi.runAllTimersAsync();
      await submitPromise;

      const captured = h.rootStore.getSnapshot().error as Error;
      expect(captured).toBeInstanceOf(Error);
      expect(captured.message).toBe("graph blew up");
      expect("code" in captured).toBe(false);
      expect(onError).toHaveBeenCalledWith(captured);
    });

    it("preserves a non-empty lifecycle code on submit failure", async () => {
      const h = makeHarness();
      const onError = vi.fn();
      const submitPromise = h.coordinator.submit({ count: 1 }, { onError });
      await h.terminalRegistered();
      h.resolveSubmit();
      h.resolveTerminal({
        event: "failed",
        error: "opaque failure",
        code: "AUTH_EXPIRED",
      });
      await vi.runAllTimersAsync();
      await submitPromise;

      const captured = h.rootStore.getSnapshot().error as Error & {
        code?: string;
      };
      expect(captured).toBeInstanceOf(Error);
      expect(captured.message).toBe("opaque failure");
      expect(captured.code).toBe("AUTH_EXPIRED");
      expect(onError).toHaveBeenCalledWith(captured);
      expect((onError.mock.calls[0][0] as { code?: string }).code).toBe(
        "AUTH_EXPIRED"
      );
    });

    it.each([
      { label: "empty", code: "" },
      { label: "non-string", code: 401 as unknown as string },
    ])("does not attach a $label lifecycle code on submit failure", async ({
      code,
    }) => {
      const h = makeHarness();
      const onError = vi.fn();
      const submitPromise = h.coordinator.submit({ count: 1 }, { onError });
      await h.terminalRegistered();
      h.resolveSubmit();
      h.resolveTerminal({
        event: "failed",
        error: "opaque failure",
        code,
      });
      await vi.runAllTimersAsync();
      await submitPromise;

      const captured = h.rootStore.getSnapshot().error as Error;
      expect(captured.message).toBe("opaque failure");
      expect("code" in captured).toBe(false);
      expect(onError).toHaveBeenCalledWith(captured);
      expect("code" in (onError.mock.calls[0][0] as object)).toBe(false);
    });

    it("returns early without dispatching when disposed", async () => {
      const h = makeHarness();
      h.setDisposed(true);
      await h.coordinator.submit({ count: 1 });
      expect(h.submitRun).not.toHaveBeenCalled();
    });

    it("never dispatches when an onError callback throws", async () => {
      const h = makeHarness();
      const onError = vi.fn(() => {
        throw new Error("callback explosion");
      });
      const submitPromise = h.coordinator.submit({ count: 1 }, { onError });
      await h.terminalRegistered();
      h.rejectSubmit(new Error("boom"));
      await vi.runAllTimersAsync();
      // The coordinator must swallow the callback throw rather than
      // reject submit().
      await expect(submitPromise).resolves.toBeUndefined();
    });
  });

  describe("multitaskStrategy", () => {
    it("interrupts the active run by default and starts the new one", async () => {
      const h = makeHarness();

      const first = h.coordinator.submit({ count: 1 });
      const firstControl = await h.terminalRegistered();
      // Now start a second submit; the first's abort signal should fire.
      const second = h.coordinator.submit({ count: 2 });
      // Wait for the second `awaitNextTerminal` registration.
      // The terminalRegistered deferred is reset on each submit, so
      // ask harness for a fresh registration.
      // First submit's resolve from rollback flushes its `aborted` terminal
      // path through setTimeout in the lifecycle tracker; here it surfaces
      // through awaitNextTerminal's abort listener.
      await flush();
      expect(firstControl.signal.aborted).toBe(true);

      // The first submit will resolve via its abort path automatically.
      h.resolveSubmit(); // first dispatch resolves
      // For the second submit, register and complete normally.
      const secondControl = await h.currentTerminal();
      expect(secondControl).toBeDefined();
      h.resolveSubmit({ run_id: "run-2" });
      h.resolveTerminal({ event: "completed" });
      await vi.runAllTimersAsync();
      await Promise.all([first, second]);

      expect(
        h.submitRun.mock.calls.map(([params]) => params.multitaskStrategy)
      ).toEqual([undefined, "interrupt"]);
    });

    it("leaves the default to the server for a run the thread no longer shows", async () => {
      const h = makeHarness();

      const first = h.coordinator.submit({ count: 1 });
      await h.terminalRegistered();
      h.rootStore.setState((s) => ({ ...s, isLoading: false }));
      const second = h.coordinator.submit({ count: 2 });
      await flush();
      h.resolveSubmit({ run_id: "run-1" });
      await h.currentTerminal();
      h.resolveSubmit({ run_id: "run-2" });
      h.resolveTerminal({ event: "completed" });
      await vi.runAllTimersAsync();
      await Promise.all([first, second]);

      expect(
        h.submitRun.mock.calls.map(([params]) => params.multitaskStrategy)
      ).toEqual([undefined, undefined]);
    });

    it("sends the caller's strategy when no run is in flight", async () => {
      const h = makeHarness();

      const submit = h.coordinator.submit(
        { count: 1 },
        { multitaskStrategy: "rollback" }
      );
      await h.terminalRegistered();
      h.resolveSubmit({ run_id: "run-1" });
      h.resolveTerminal({ event: "completed" });
      await vi.runAllTimersAsync();
      await submit;

      expect(h.submitRun.mock.calls[0][0].multitaskStrategy).toBe("rollback");
    });

    it("rejects when an active run exists and strategy is 'reject'", async () => {
      const h = makeHarness();
      const first = h.coordinator.submit({ count: 1 });
      await h.terminalRegistered();

      await expect(
        h.coordinator.submit({ count: 2 }, { multitaskStrategy: "reject" })
      ).rejects.toThrow(/already in flight.*reject/);

      // Clean up first submit.
      h.resolveSubmit();
      h.resolveTerminal({ event: "completed" });
      await vi.runAllTimersAsync();
      await first;
    });

    it("enqueues when an active run exists and strategy is 'enqueue'", async () => {
      const h = makeHarness();
      const first = h.coordinator.submit({ count: 1 });
      await h.terminalRegistered();

      await h.coordinator.submit(
        { count: 2 },
        { multitaskStrategy: "enqueue" }
      );

      expect(h.queueStore.getSnapshot()).toHaveLength(1);
      expect(h.queueStore.getSnapshot()[0].values).toEqual({ count: 2 });
      // Only the first submit dispatched; the queued one waits.
      expect(h.submitRun).toHaveBeenCalledTimes(1);

      // Cleanly resolve the first run.
      h.resolveSubmit();
      h.resolveTerminal({ event: "completed" });
      await vi.runAllTimersAsync();
      await first;
    });

    it("enqueues when the active run was only observed via isLoading (never locally submitted)", async () => {
      const h = makeHarness();
      h.rootStore.setState((s) => ({ ...s, isLoading: true }));

      await h.coordinator.submit(
        { count: 2 },
        { multitaskStrategy: "enqueue" }
      );

      expect(h.queueStore.getSnapshot()).toHaveLength(1);
      expect(h.queueStore.getSnapshot()[0].values).toEqual({ count: 2 });
      expect(h.submitRun).not.toHaveBeenCalled();
    });

    it("rejects when the active run was only observed via isLoading (never locally submitted)", async () => {
      const h = makeHarness();
      h.rootStore.setState((s) => ({ ...s, isLoading: true }));

      await expect(
        h.coordinator.submit({ count: 2 }, { multitaskStrategy: "reject" })
      ).rejects.toThrow(/already in flight.*reject/);
      expect(h.submitRun).not.toHaveBeenCalled();
    });

    it("drains a locally-queued entry once an observed (never self-dispatched) run settles", async () => {
      // Mirrors what the controller wires up via LifecycleLoadingTracker's
      // onSettled callback.
      const h = makeHarness();
      h.queueStore.setState(() => [
        {
          id: "queued-1",
          values: { count: 2 },
          options: undefined,
          createdAt: new Date(),
        },
      ]);

      h.coordinator.scheduleQueueDrainOnObservedIdle();
      await nextTask();

      expect(h.submitRun).toHaveBeenCalledTimes(1);
      expect(h.submitRun.mock.calls[0]?.[0]?.input).toEqual({ count: 2 });
      expect(h.queueStore.getSnapshot()).toHaveLength(0);

      // Clean up the drained submit's own terminal race.
      await h.terminalRegistered();
      h.resolveSubmit({ run_id: "run-drained" });
      h.resolveTerminal({ event: "completed" });
      await vi.runAllTimersAsync();
    });

    it("does not drain if a second observed run is already active when the drain macrotask fires", async () => {
      const h = makeHarness();
      h.queueStore.setState(() => [
        {
          id: "queued-1",
          values: { count: 2 },
          options: undefined,
          createdAt: new Date(),
        },
      ]);

      h.coordinator.scheduleQueueDrainOnObservedIdle();
      // A second observed run starts before the drain runs.
      h.rootStore.setState((s) => ({ ...s, isLoading: true }));
      await nextTask();

      expect(h.submitRun).not.toHaveBeenCalled();
      expect(h.queueStore.getSnapshot()).toHaveLength(1);
    });

    it("drains the queue when other code clears every pending timer", async () => {
      const h = makeHarness();
      h.queueStore.setState(() => [
        {
          id: "queued-1",
          values: { count: 2 },
          options: undefined,
          createdAt: new Date(),
        },
      ]);

      h.coordinator.scheduleQueueDrainOnObservedIdle();
      vi.clearAllTimers();
      await vi.waitFor(() => expect(h.submitRun).toHaveBeenCalledTimes(1));

      expect(h.queueStore.getSnapshot()).toHaveLength(0);
      await h.terminalRegistered();
      h.resolveSubmit({ run_id: "run-drained" });
      h.resolveTerminal({ event: "completed" });
      await vi.runAllTimersAsync();
    });

    it("enqueues a follow-up fired in the same tick as dispatch", async () => {
      const h = makeHarness();
      const first = h.coordinator.submit({ count: 1 });
      void h.coordinator.submit({ count: 2 }, { multitaskStrategy: "enqueue" });
      await flush();

      expect(h.queueStore.getSnapshot()).toHaveLength(1);
      expect(h.queueStore.getSnapshot()[0].values).toEqual({ count: 2 });
      expect(h.submitRun).toHaveBeenCalledTimes(1);
      expect(h.submitRun.mock.calls[0]?.[0]?.input).toEqual({ count: 1 });

      await h.terminalRegistered();
      h.resolveSubmit({ run_id: "run-1" });
      h.resolveTerminal({ event: "completed" });
      await vi.runAllTimersAsync();
      await first;
    });

    it("drains the queue after the active run terminates", async () => {
      const h = makeHarness();
      const first = h.coordinator.submit({ count: 1 });
      await h.terminalRegistered();

      await h.coordinator.submit(
        { count: 2 },
        { multitaskStrategy: "enqueue" }
      );
      expect(h.queueStore.getSnapshot()).toHaveLength(1);

      h.resolveSubmit({ run_id: "run-1" });
      h.resolveTerminal({ event: "completed" });
      await vi.runAllTimersAsync();
      await first;

      await nextTask();
      // The queued submit now in-flight; ack it so we don't leak.
      const second = await h.currentTerminal();
      expect(second).toBeDefined();
      expect(h.submitRun).toHaveBeenCalledTimes(2);
      expect(h.queueStore.getSnapshot()).toHaveLength(0);

      h.resolveSubmit({ run_id: "run-2" });
      h.resolveTerminal({ event: "completed" });
      await vi.runAllTimersAsync();
    });
  });

  describe("queue management", () => {
    it("cancelQueued removes a matching entry and returns true", async () => {
      const h = makeHarness();
      const first = h.coordinator.submit({ count: 1 });
      await h.terminalRegistered();

      await h.coordinator.submit(
        { count: 2 },
        { multitaskStrategy: "enqueue" }
      );
      const queued = h.queueStore.getSnapshot();
      expect(queued).toHaveLength(1);

      const removed = await h.coordinator.cancelQueued(queued[0].id);
      expect(removed).toBe(true);
      expect(h.queueStore.getSnapshot()).toHaveLength(0);

      // Cleanup.
      h.resolveSubmit();
      h.resolveTerminal({ event: "completed" });
      await vi.runAllTimersAsync();
      await first;
    });

    it("cancelQueued returns false for an unknown id", async () => {
      const h = makeHarness();
      const removed = await h.coordinator.cancelQueued("nope");
      expect(removed).toBe(false);
    });

    it("clearQueue empties the queue", async () => {
      const h = makeHarness();
      const first = h.coordinator.submit({ count: 1 });
      await h.terminalRegistered();

      await h.coordinator.submit(
        { count: 2 },
        { multitaskStrategy: "enqueue" }
      );
      await h.coordinator.submit(
        { count: 3 },
        { multitaskStrategy: "enqueue" }
      );
      expect(h.queueStore.getSnapshot()).toHaveLength(2);

      await h.coordinator.clearQueue();
      expect(h.queueStore.getSnapshot()).toEqual([]);

      h.resolveSubmit();
      h.resolveTerminal({ event: "completed" });
      await vi.runAllTimersAsync();
      await first;
    });
  });

  describe("stop / abortActiveRun", () => {
    it("stop() aborts the active run and clears isLoading", async () => {
      const h = makeHarness();
      const submitPromise = h.coordinator.submit({ count: 1 });
      const control = await h.terminalRegistered();
      expect(h.rootStore.getSnapshot().isLoading).toBe(true);

      await h.coordinator.stop();
      expect(control.signal.aborted).toBe(true);
      expect(h.rootStore.getSnapshot().isLoading).toBe(false);

      // Let the in-flight dispatch settle to clean up.
      h.resolveSubmit();
      await vi.runAllTimersAsync();
      await submitPromise;

      expect(h.onRunCompleted).toHaveBeenCalledWith("stopped", "run-1");
    });

    it("abortActiveRun() aborts without forcing isLoading=false", async () => {
      const h = makeHarness();
      const submitPromise = h.coordinator.submit({ count: 1 });
      const control = await h.terminalRegistered();

      h.coordinator.abortActiveRun();
      expect(control.signal.aborted).toBe(true);

      h.resolveSubmit();
      await vi.runAllTimersAsync();
      await submitPromise;
    });
  });

  describe("thread id management", () => {
    it("hydrates when an override threadId is supplied", async () => {
      const h = makeHarness({ threadId: "thread-1" });
      const submitPromise = h.coordinator.submit(
        { count: 1 },
        { threadId: "thread-2" }
      );
      await h.terminalRegistered();
      h.resolveSubmit();
      h.resolveTerminal({ event: "completed" });
      await vi.runAllTimersAsync();
      await submitPromise;

      expect(h.hydrate).toHaveBeenCalledWith("thread-2");
    });

    it("mints a thread id when none is bound and notifies onThreadId", async () => {
      const h = makeHarness({ threadId: null });
      const submitPromise = h.coordinator.submit({ count: 1 });
      await h.terminalRegistered();

      expect(h.options.onThreadId).toHaveBeenCalledOnce();
      const minted = (h.options.onThreadId as ReturnType<typeof vi.fn>).mock
        .calls[0][0];
      expect(typeof minted).toBe("string");
      expect(minted.length).toBeGreaterThan(8);
      expect(h.rememberSelfCreatedThreadId).toHaveBeenCalledWith(minted);
      expect(h.rootStore.getSnapshot().threadId).toBe(minted);

      h.resolveSubmit();
      h.resolveTerminal({ event: "completed" });
      await vi.runAllTimersAsync();
      await submitPromise;
    });
  });

  describe("self-created thread lifecycle", () => {
    it("passes deferRootPump=true to ensureThread on a self-created submit", async () => {
      const h = makeHarness({ threadId: null });
      const submitPromise = h.coordinator.submit({ count: 1 });
      await h.terminalRegistered();

      const lastEnsureCall = h.ensureThread.mock.calls.at(-1);
      expect(lastEnsureCall).toBeDefined();
      expect(lastEnsureCall![1]).toBe(true);

      h.resolveSubmit();
      h.resolveTerminal({ event: "completed" });
      await vi.runAllTimersAsync();
      await submitPromise;
    });

    it("fires startDeferredRootPump and forgetSelfCreatedThreadId after dispatch resolves", async () => {
      const h = makeHarness({ threadId: null });
      const submitPromise = h.coordinator.submit({ count: 1 });
      await h.terminalRegistered();

      expect(h.startDeferredRootPump).not.toHaveBeenCalled();
      expect(h.forgetSelfCreatedThreadId).not.toHaveBeenCalled();

      h.resolveSubmit();
      // Let the .then() microtasks fan out.
      await vi.runAllTimersAsync();

      expect(h.startDeferredRootPump).toHaveBeenCalledOnce();
      expect(h.forgetSelfCreatedThreadId).toHaveBeenCalledOnce();
      expect(h.abandonDeferredRootPump).not.toHaveBeenCalled();

      h.resolveTerminal({ event: "completed" });
      await vi.runAllTimersAsync();
      await submitPromise;
    });

    it("calls abandonDeferredRootPump when a self-created dispatch fails", async () => {
      const h = makeHarness({ threadId: null });
      const submitPromise = h.coordinator.submit({ count: 1 });
      await h.terminalRegistered();

      const err = new Error("dispatch failed");
      h.rejectSubmit(err);
      await vi.runAllTimersAsync();
      await submitPromise;

      expect(h.rootStore.getSnapshot().error).toBe(err);
      expect(h.abandonDeferredRootPump).toHaveBeenCalledOnce();
      // Keep the self-created mark so a retry still defers the pump —
      // the server row was never created.
      expect(h.forgetSelfCreatedThreadId).not.toHaveBeenCalled();
      expect(h.startDeferredRootPump).not.toHaveBeenCalled();
    });

    it("does not call abandonDeferredRootPump when dispatch fails on a hydrated thread", async () => {
      const h = makeHarness({ threadId: "thread-existing" });
      const submitPromise = h.coordinator.submit({ count: 1 });
      await h.terminalRegistered();

      const err = new Error("dispatch failed");
      h.rejectSubmit(err);
      await vi.runAllTimersAsync();
      await submitPromise;

      expect(h.rootStore.getSnapshot().error).toBe(err);
      expect(h.abandonDeferredRootPump).not.toHaveBeenCalled();
    });

    it("defers the root pump for an externally-minted id pending server create", async () => {
      const h = makeHarness({ threadId: "thread-minted-externally" });
      h.selfCreatedThreadIds.add("thread-minted-externally");

      const submitPromise = h.coordinator.submit({ count: 1 });
      await h.terminalRegistered();

      const lastEnsureCall = h.ensureThread.mock.calls.at(-1);
      expect(lastEnsureCall).toBeDefined();
      expect(lastEnsureCall![1]).toBe(true);

      h.resolveSubmit();
      await vi.runAllTimersAsync();
      expect(h.startDeferredRootPump).toHaveBeenCalledOnce();
      expect(h.forgetSelfCreatedThreadId).toHaveBeenCalledWith(
        "thread-minted-externally"
      );

      h.resolveTerminal({ event: "completed" });
      await vi.runAllTimersAsync();
      await submitPromise;
    });
  });

  describe("server-backed queue adapter", () => {
    it("detachQueue() reaches the adapter: releases its thread subscription", async () => {
      const fakeRuns = {
        create: vi.fn().mockResolvedValue({ run_id: "run-1" }),
        list: vi.fn().mockResolvedValue([]),
        cancel: vi.fn(),
      };
      const h = makeHarness({}, {}, {
        client: { runs: fakeRuns } as never,
        queue: "server",
      });

      const first = h.coordinator.submit({ count: 1 });
      await h.terminalRegistered();
      await h.coordinator.submit({ count: 2 }, { multitaskStrategy: "enqueue" });

      const onEventMock = h.thread.onEvent as ReturnType<typeof vi.fn>;
      const unsubscribe = onEventMock.mock.results[0]?.value as
        | ReturnType<typeof vi.fn>
        | undefined;
      expect(unsubscribe).toBeDefined();

      h.coordinator.detachQueue();

      expect(unsubscribe).toHaveBeenCalled();

      h.resolveSubmit();
      h.resolveTerminal({ event: "completed" });
      await vi.runAllTimersAsync();
      await first;
    });

    it("hydrateQueue() reaches the adapter: populates queueStore from runs.list", async () => {
      const fakeRuns = {
        create: vi.fn(),
        list: vi.fn().mockResolvedValue([
          {
            run_id: "run-x",
            created_at: new Date().toISOString(),
            kwargs: { input: { count: 5 } },
          },
        ]),
        cancel: vi.fn(),
      };
      const h = makeHarness({}, {}, {
        client: { runs: fakeRuns } as never,
        queue: "server",
      });

      await h.coordinator.hydrateQueue("thread-1");

      expect(fakeRuns.list).toHaveBeenCalledWith(
        "thread-1",
        expect.objectContaining({ status: "pending" })
      );
      expect(h.queueStore.getSnapshot()).toHaveLength(1);
      expect(h.queueStore.getSnapshot()[0].runId).toBe("run-x");
      expect(h.queueStore.getSnapshot()[0].values).toEqual({ count: 5 });
    });

    it("never rejects submit() when the adapter's enqueue() throws: the caller-visible contract must stay non-throwing", async () => {
      const boom = new Error("create() failed");
      const fakeRuns = {
        create: vi.fn().mockRejectedValue(boom),
        list: vi.fn().mockResolvedValue([]),
        cancel: vi.fn(),
      };
      const onError = vi.fn();
      const h = makeHarness({}, {}, {
        client: { runs: fakeRuns } as never,
        queue: "server",
      });

      const first = h.coordinator.submit({ count: 1 });
      await h.terminalRegistered();

      // Must resolve, not reject, even though the underlying create() call fails.
      await expect(
        h.coordinator.submit(
          { count: 2 },
          { multitaskStrategy: "enqueue", onError }
        )
      ).resolves.toBeUndefined();

      expect(fakeRuns.create).toHaveBeenCalled();
      expect(onError).toHaveBeenCalledWith(boom);
      expect(h.rootStore.getSnapshot().error).toBe(boom);

      h.resolveSubmit();
      h.resolveTerminal({ event: "completed" });
      await vi.runAllTimersAsync();
      await first;
    });

    it("removes a queued entry from queueStore once the server promotes it (lifecycle 'running' + runs.list no longer pending)", async () => {
      const fakeRuns = {
        create: vi.fn().mockResolvedValue({ run_id: "run-queued-1" }),
        list: vi.fn().mockResolvedValue([]), // promoted; no longer pending
        cancel: vi.fn(),
      };
      const h = makeHarness({}, {}, {
        client: { runs: fakeRuns } as never,
        queue: "server",
      });

      const first = h.coordinator.submit({ count: 1 });
      await h.terminalRegistered();

      await h.coordinator.submit({ count: 2 }, { multitaskStrategy: "enqueue" });
      expect(h.queueStore.getSnapshot()).toHaveLength(1);
      expect(h.queueStore.getSnapshot()[0].runId).toBe("run-queued-1");

      // Simulate the server promoting the queued run: a lifecycle
      // "running" event on the thread triggers the adapter's re-check.
      const onEventCalls = (h.thread.onEvent as ReturnType<typeof vi.fn>).mock
        .calls;
      const listener = onEventCalls[onEventCalls.length - 1][0];
      listener({ method: "lifecycle", params: { data: { event: "running" } } });
      await vi.runAllTimersAsync();

      expect(h.queueStore.getSnapshot()).toHaveLength(0);

      h.resolveSubmit();
      h.resolveTerminal({ event: "completed" });
      await vi.runAllTimersAsync();
      await first;
    });

    it("ignores a serverQueue-shaped object on a custom transport: queue is decided by `queue`, never by the transport", async () => {
      const fakeRuns = {
        create: vi.fn(),
        list: vi.fn().mockResolvedValue([]),
        cancel: vi.fn(),
      };
      const h = makeHarness({}, {}, {
        transport: { serverQueue: fakeRuns } as never,
      });

      const first = h.coordinator.submit({ count: 1 });
      await h.terminalRegistered();
      await h.coordinator.submit({ count: 2 }, { multitaskStrategy: "enqueue" });

      expect(fakeRuns.create).not.toHaveBeenCalled();
      expect(h.queueStore.getSnapshot()).toHaveLength(1);
      expect(h.queueStore.getSnapshot()[0].runId).toBeUndefined();

      h.resolveSubmit();
      h.resolveTerminal({ event: "completed" });
      await vi.runAllTimersAsync();
      await first;
    });
  });

  describe("queue adapter selection: built-in transport", () => {
    it("throws when queue is 'server' but client.runs is missing a required method, instead of silently falling back to local", () => {
      const incompleteRuns = {
        create: vi.fn(),
        list: vi.fn(),
        // no `cancel`
      };

      expect(() =>
        makeHarness(
          {},
          {},
          { client: { runs: incompleteRuns } as never, queue: "server" }
        )
      ).toThrow(/queue: "server" requires client\.runs/);
    });

    it("selects the server-backed adapter when queue is 'server' and the client has a runs capability", async () => {
      const runs = {
        create: vi.fn().mockResolvedValue({ run_id: "run-1" }),
        list: vi.fn().mockResolvedValue([]),
        cancel: vi.fn(),
      };
      const h = makeHarness(
        {},
        {},
        { client: { runs } as never, queue: "server" }
      );

      const first = h.coordinator.submit({ count: 1 });
      await h.terminalRegistered();
      await h.coordinator.submit({ count: 2 }, { multitaskStrategy: "enqueue" });

      expect(runs.create).toHaveBeenCalled();

      h.resolveSubmit();
      h.resolveTerminal({ event: "completed" });
      await vi.runAllTimersAsync();
      await first;
    });

    it("selects the local adapter when the client has no runs capability", async () => {
      const h = makeHarness({}, {}, { client: {} as never });

      const first = h.coordinator.submit({ count: 1 });
      await h.terminalRegistered();
      await h.coordinator.submit({ count: 2 }, { multitaskStrategy: "enqueue" });

      // Never assigned a runId: nothing was dispatched to a server queue.
      expect(h.queueStore.getSnapshot()[0].runId).toBeUndefined();

      h.resolveSubmit();
      h.resolveTerminal({ event: "completed" });
      await vi.runAllTimersAsync();
      await first;

      // Local adapter drains client-side once the active run terminates;
      // a server-backed adapter would never do this on its own.
      await nextTask();
      expect(h.submitRun).toHaveBeenCalledTimes(2);
    });

    it("selects the local adapter by default even when the client has a runs capability", async () => {
      // `queue` intentionally omitted.
      const runs = {
        create: vi.fn().mockResolvedValue({ run_id: "run-1" }),
        list: vi.fn().mockResolvedValue([]),
        cancel: vi.fn(),
      };
      const h = makeHarness({}, {}, { client: { runs } as never });

      const first = h.coordinator.submit({ count: 1 });
      await h.terminalRegistered();
      await h.coordinator.submit({ count: 2 }, { multitaskStrategy: "enqueue" });

      expect(runs.create).not.toHaveBeenCalled();
      expect(h.queueStore.getSnapshot()[0].runId).toBeUndefined();

      h.resolveSubmit();
      h.resolveTerminal({ event: "completed" });
      await vi.runAllTimersAsync();
      await first;
    });
  });

  describe("dispatchResume (terminal failures)", () => {
    it("preserves a non-empty lifecycle code on a resumed-run failure", async () => {
      const h = makeHarness();
      const resumePromise = h.coordinator.dispatchResume(async () => undefined);
      await h.terminalRegistered();
      await resumePromise;

      h.resolveTerminal({
        event: "failed",
        error: "opaque failure",
        code: "AUTH_EXPIRED",
      });
      await vi.runAllTimersAsync();
      await flush();

      const captured = h.rootStore.getSnapshot().error as Error & {
        code?: string;
      };
      expect(captured).toBeInstanceOf(Error);
      expect(captured.message).toBe("opaque failure");
      expect(captured.code).toBe("AUTH_EXPIRED");
    });

    it("preserves code on UnknownInterruptError when a refused resume also carries a code", async () => {
      const h = makeHarness();
      const resumePromise = h.coordinator.dispatchResume(async () => undefined);
      await h.terminalRegistered();
      await resumePromise;

      h.resolveTerminal({
        event: "failed",
        error: "Unknown or already-consumed interrupt: int-1",
        code: "AUTH_EXPIRED",
        refusal: {
          reason: "not_pending",
          interruptIds: ["int-1"],
          pendingIds: ["int-2"],
        },
      });
      await vi.runAllTimersAsync();
      await flush();

      const captured = h.rootStore.getSnapshot().error;
      expect(isUnknownInterruptError(captured)).toBe(true);
      expect(captured).toMatchObject({
        name: "UnknownInterruptError",
        message: "Unknown or already-consumed interrupt: int-1",
        reason: "not_pending",
        interruptIds: ["int-1"],
        pendingIds: ["int-2"],
        code: "AUTH_EXPIRED",
      });
    });

    it.each([
      { label: "missing", code: undefined },
      { label: "empty", code: "" },
      { label: "non-string", code: 401 as unknown as string },
    ])(
      "does not attach a $label lifecycle code on a resumed-run failure",
      async ({ code }) => {
        const h = makeHarness();
        const resumePromise = h.coordinator.dispatchResume(
          async () => undefined
        );
        await h.terminalRegistered();
        await resumePromise;

        h.resolveTerminal({
          event: "failed",
          error: "opaque failure",
          ...(code !== undefined ? { code } : {}),
        });
        await vi.runAllTimersAsync();
        await flush();

        const captured = h.rootStore.getSnapshot().error as Error;
        expect(captured.message).toBe("opaque failure");
        expect("code" in captured).toBe(false);
      }
    );
  });
});
