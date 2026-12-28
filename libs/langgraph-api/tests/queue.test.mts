import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { v7 as uuid7 } from "@langchain/core/utils/uuid";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { type AuthContext, registerAuth } from "../src/auth/index.mjs";
import meta from "../src/api/meta.mjs";
import { getAssistantId, registerFromEnv } from "../src/graph/load.mjs";
import { logger } from "../src/logging.mjs";
import { PROTOCOL_STREAM_RUN_KEY } from "../src/protocol/constants.mjs";
import { queue } from "../src/queue.mjs";
import { checkpointer } from "../src/storage/checkpoint.mjs";
import {
  FileSystemOps,
  RESUMABLE_STREAM_TTL_MS,
  RUN_LOG_GRACE_MS,
  StreamManager,
  ThreadStreamManager,
} from "../src/storage/ops.mjs";
import { FileSystemPersistence } from "../src/storage/persist.mjs";
import type { Run, RunKwargs, Store } from "../src/storage/types.mjs";
import { gatherIterator } from "./utils.mjs";

let cleanup: (() => Promise<void>) | undefined;

beforeAll(() =>
  registerAuth(
    { path: "./auth.mts:auth" },
    { cwd: fileURLToPath(new URL("./graphs", import.meta.url)) }
  )
);

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
  await cleanup?.();
  cleanup = undefined;
});

async function openOps() {
  const cwd = mkdtempSync(join(tmpdir(), "lg-api-queue-"));
  const conn = await new FileSystemPersistence<Store>(
    ".langgraphjs_ops.json",
    () => ({
      runs: {},
      threads: {},
      assistants: {},
      assistant_versions: [],
      retry_counter: {},
    })
  ).initialize(cwd);
  const checkpoints = await checkpointer.initialize(cwd);
  cleanup = async () => {
    await conn.flush();
    await checkpoints.flush();
    rmSync(cwd, { recursive: true, force: true });
  };

  const ops = new FileSystemOps(conn);
  await registerFromEnv(
    ops.assistants,
    {
      delay: "./delay.mts:graph",
      ask_twice: "./ask_twice.mts:graph",
      error: "./error.mts:graph",
    },
    { cwd: fileURLToPath(new URL("./graphs", import.meta.url)) }
  );

  const createRun = async (
    kwargs: RunKwargs,
    options?: { afterSeconds?: number }
  ) => {
    const thread = await ops.threads.put(
      uuid7(),
      { if_exists: "raise" },
      undefined
    );
    const [run] = await ops.runs.put(
      uuid7(),
      getAssistantId("delay"),
      kwargs,
      { threadId: thread.thread_id, ...options },
      undefined
    );
    return run;
  };
  const statusOf = async (run: Run) =>
    (await ops.runs.get(run.run_id, run.thread_id, undefined))?.status;

  return { ops, createRun, statusOf };
}

async function startQueue() {
  const opened = await openOps();
  void queue(opened.ops);
  return opened;
}

async function runOnce(
  ops: FileSystemOps,
  run: Run,
  whileHeld?: () => Promise<unknown>
) {
  vi.advanceTimersByTime(1);
  const worker = ops.runs.next();
  expect((await worker.next()).value?.run.run_id, "the claimed run").toBe(
    run.run_id
  );
  await ops.runs.stream.publish({
    runId: run.run_id,
    resumable: false,
    event: "values",
    data: { delay: 0 },
  });
  await ops.runs.setStatus(run.run_id, "success");
  await whileHeld?.();
  await worker.next();
}

it("advertises run tracing sessions in /info", async () => {
  const response = await meta.request("/info");
  expect(await response.json()).toMatchObject({
    flags: { langsmith_tracing_session_on_runs: true },
  });
});

it.each([
  ["true", "project", "legacy", undefined, "project"],
  ["true", undefined, "legacy", undefined, "legacy"],
  ["true", undefined, undefined, undefined, "default"],
  ["false", "project", undefined, undefined, null],
  ["true", "project", undefined, "override", "override"],
  ["false", "project", undefined, "override", "override"],
])(
  "persists the tracing session (tracing=%s, project=%s, legacy=%s, override=%s)",
  async (tracing, project, legacy, override, expected) => {
    for (const key of [
      "LANGSMITH_TRACING_V2",
      "LANGCHAIN_TRACING_V2",
      "LANGCHAIN_TRACING",
    ]) {
      vi.stubEnv(key, undefined);
    }
    vi.stubEnv("LANGSMITH_TRACING", tracing);
    vi.stubEnv("LANGSMITH_PROJECT", project);
    vi.stubEnv("LANGCHAIN_PROJECT", legacy);
    vi.stubEnv("LANGCHAIN_SESSION", undefined);
    vi.stubEnv("LANGSMITH_AGENT_ID", undefined);
    vi.stubEnv("LANGSMITH_AGENT_ENVIRONMENT", undefined);

    const { ops, createRun } = await openOps();
    const run = await createRun({
      config: { configurable: { langsmith_project: override } },
    });
    expect(run.langsmith_session_name).toBe(expected);

    vi.stubEnv("LANGSMITH_PROJECT", "changed-project");
    expect(
      (await ops.runs.get(run.run_id, run.thread_id, undefined))
        ?.langsmith_session_name
    ).toBe(expected);
  }
);

it.each([
  ["true", undefined, { id: "demo-agent", environment: "LOCAL" }, null],
  ["true", "project", null, "project"],
  ["false", undefined, null, null],
])(
  "reports the agent the server traces to (tracing=%s, project=%s)",
  async (tracing, project, agent, sessionName) => {
    for (const key of [
      "LANGSMITH_TRACING_V2",
      "LANGCHAIN_TRACING_V2",
      "LANGCHAIN_TRACING",
      "LANGCHAIN_PROJECT",
      "LANGCHAIN_SESSION",
    ]) {
      vi.stubEnv(key, undefined);
    }
    vi.stubEnv("LANGSMITH_TRACING", tracing);
    vi.stubEnv("LANGSMITH_PROJECT", project);
    vi.stubEnv("LANGSMITH_AGENT_ID", "demo-agent");
    vi.stubEnv("LANGSMITH_AGENT_ENVIRONMENT", "local");

    const response = await meta.request("/info");
    expect((await response.json()).langsmith_agent).toEqual(agent);

    const { createRun } = await openOps();
    const run = await createRun({});
    expect(run.langsmith_session_name).toBe(sessionName);
  }
);

it("picks up later runs after a thread is deleted under its running run", async () => {
  const errors = vi.spyOn(logger, "error").mockImplementation(() => logger);
  const { ops, createRun, statusOf } = await startQueue();

  const first = await createRun({ input: { delay: 500 } });
  await expect.poll(() => statusOf(first), { timeout: 3_000 }).toBe("running");
  await ops.threads.delete(first.thread_id, undefined);

  const second = await createRun({ input: { delay: 0 } });
  await expect.poll(() => statusOf(second), { timeout: 5_000 }).toBe("success");
  expect(errors).not.toHaveBeenCalled();
});

it("logs a thread write that fails after a rollback", async () => {
  const errors = vi.spyOn(logger, "error").mockImplementation(() => logger);
  const { ops, createRun, statusOf } = await startQueue();
  vi.spyOn(ops.threads, "setStatus").mockRejectedValue(new Error("disk full"));

  const run = await createRun({ input: { delay: 1_000 } });
  await expect.poll(() => statusOf(run), { timeout: 3_000 }).toBe("running");
  await ops.runs.cancel(
    run.thread_id,
    [run.run_id],
    { action: "rollback" },
    undefined
  );

  await expect.poll(() => errors.mock.calls.length).toBe(1);
  expect(errors).toHaveBeenCalledWith(expect.stringContaining("disk full"), {
    run_id: run.run_id,
  });
});

it("picks up later runs after a run's webhook can't be reached", async () => {
  const errors = vi.spyOn(logger, "error").mockImplementation(() => logger);
  const { createRun, statusOf } = await startQueue();

  const first = await createRun({
    input: { delay: 0 },
    webhook: "http://127.0.0.1:0/webhook",
  });
  const second = await createRun({ input: { delay: 0 } });
  await expect.poll(() => statusOf(second), { timeout: 5_000 }).toBe("success");
  expect(errors).toHaveBeenCalledOnce();
  expect(errors).toHaveBeenCalledWith(
    expect.stringContaining("Background worker failed"),
    { run_id: first.run_id }
  );
});

it("two joiners of a non-resumable run each get every event", async () => {
  const { ops, createRun } = await startQueue();
  const run = await createRun(
    { input: { delay: 0 }, stream_mode: ["values"] },
    { afterSeconds: 1 }
  );
  const join = (lastEventId?: string) =>
    gatherIterator(
      ops.runs.stream.join(
        run.run_id,
        run.thread_id,
        { lastEventId },
        undefined
      )
    );

  const [first, second] = await Promise.all([join(), join()]);
  expect(first.map((event) => event.event)).toEqual([
    "metadata",
    "values",
    "values",
  ]);
  expect(second).toEqual(first);
  expect(await join("-1"), "a replay after the run ended").toEqual(first);
  expect(await join(), "a live join after the run ended").toEqual([]);
});

it("runs.join() does not empty an open stream", async () => {
  const { ops, createRun } = await startQueue();
  const run = await createRun(
    { input: { delay: 0 }, stream_mode: ["values"] },
    { afterSeconds: 1 }
  );
  const stream = ops.runs.stream.join(
    run.run_id,
    run.thread_id,
    { lastEventId: undefined },
    undefined
  );

  const first = await stream.next();
  const joined = await ops.runs.join(run.run_id, run.thread_id, undefined);
  const events = [first.value, ...(await gatherIterator(stream))];

  expect(events.map((event) => event?.event)).toEqual([
    "metadata",
    "values",
    "values",
  ]);
  expect(joined).toEqual(events.at(-1)?.data);
  expect(
    await ops.runs.wait(run.run_id, run.thread_id, undefined),
    "a wait after the run ended"
  ).toEqual(joined);
});

it("replays a finished run's log for a grace period, then frees it", async () => {
  vi.useFakeTimers();
  const { ops, createRun } = await openOps();
  const run = await createRun({ input: { delay: 0 } });
  await runOnce(ops, run);

  vi.advanceTimersByTime(RUN_LOG_GRACE_MS - 1);
  const replay = ops.runs.stream.join(
    run.run_id,
    run.thread_id,
    { lastEventId: "-1" },
    undefined
  );
  expect(
    (await replay.next()).value,
    "a replay inside the grace period"
  ).toMatchObject({ event: "values", data: { delay: 0 } });
  await replay.return(undefined);

  vi.advanceTimersByTime(1);
  expect(
    StreamManager.readers.get(run.run_id),
    "the log after the grace period"
  ).toBeUndefined();
});

it.each([
  [
    "run",
    (ops: FileSystemOps, run: Run) =>
      ops.runs.delete(run.run_id, run.thread_id, undefined),
  ],
  [
    "run's thread",
    (ops: FileSystemOps, run: Run) =>
      ops.threads.delete(run.thread_id, undefined),
  ],
])(
  "frees a finished run's log as soon as the %s is deleted",
  async (_, remove) => {
    vi.useFakeTimers();
    const { ops, createRun } = await openOps();
    const run = await createRun({ input: { delay: 0 } });
    await runOnce(ops, run);

    await remove(ops, run);
    expect(StreamManager.readers.get(run.run_id)).toBeUndefined();
  }
);

it("keeps a stateless run's log for the grace period after its thread is deleted with it", async () => {
  vi.useFakeTimers();
  const { ops, createRun } = await openOps();
  const run = await createRun({ input: { delay: 0 }, temporary: true });
  await runOnce(ops, run, () => ops.threads.delete(run.thread_id, undefined));

  expect(
    StreamManager.readers.get(run.run_id),
    "the log right after the run"
  ).toBeDefined();
  vi.advanceTimersByTime(RUN_LOG_GRACE_MS);
  expect(
    StreamManager.readers.get(run.run_id),
    "the log after the grace period"
  ).toBeUndefined();
});

it("keeps a re-queued run's log until a grace period after its last attempt", async () => {
  vi.useFakeTimers();
  const { ops, createRun } = await openOps();
  const run = await createRun({ input: { delay: 0 } });
  await runOnce(ops, run);
  await ops.runs.setStatus(run.run_id, "pending");

  await runOnce(ops, run, async () =>
    vi.advanceTimersByTime(RUN_LOG_GRACE_MS)
  );
  expect(
    StreamManager.readers.get(run.run_id),
    "the log right after the second attempt"
  ).toBeDefined();
  vi.advanceTimersByTime(RUN_LOG_GRACE_MS);
  expect(
    StreamManager.readers.get(run.run_id),
    "the log after the grace period"
  ).toBeUndefined();
});

it("a checkpoint join of a retried run starts after its last attempt's mark of that checkpoint", async () => {
  vi.useFakeTimers();
  const { ops, createRun } = await openOps();
  const run = await createRun({ input: { delay: 0 } });
  const checkpointId = uuid7();
  const runAttempt = async (attempt: number) => {
    vi.advanceTimersByTime(1);
    const worker = ops.runs.next();
    expect((await worker.next()).value?.attempt, "the claimed attempt").toBe(
      attempt
    );
    const publish = (event: string, data: unknown) =>
      ops.runs.stream.publish({
        runId: run.run_id,
        resumable: false,
        event,
        data,
      });
    await publish("metadata", { run_id: run.run_id, attempt });
    await ops.runs.stream.mark?.({ runId: run.run_id, checkpointId, attempt });
    await publish("values", { attempt });
    await ops.runs.setStatus(run.run_id, "success");
    await worker.next();
  };
  await runAttempt(1);
  await ops.runs.setStatus(run.run_id, "pending");
  await runAttempt(2);

  const join = async (lastEventId: string | undefined, checkpoint?: string) => {
    const events = gatherIterator(
      ops.runs.stream.join(
        run.run_id,
        run.thread_id,
        { lastEventId, checkpointId: checkpoint },
        undefined
      )
    );
    await vi.advanceTimersByTimeAsync(500);
    return await events;
  };
  const afterLastMark = [
    { id: "4", event: "metadata", data: { run_id: run.run_id, attempt: 2 } },
    { id: "5", event: "values", data: { attempt: 2 } },
  ];

  expect(await join("-1", checkpointId)).toEqual(afterLastMark);
  expect(
    await join(undefined, checkpointId),
    "without a Last-Event-ID"
  ).toEqual(afterLastMark);
  expect(
    (await join("-1")).map(({ id }) => id),
    "a replay without a checkpoint"
  ).toEqual(["0", "2", "3", "5"]);
});

it.each<[string, number, RunKwargs]>([
  ["a run", 3, {}],
  ["a stateless run", 0, { temporary: true }],
  ["a protocol run", 0, { [PROTOCOL_STREAM_RUN_KEY]: true }],
  ["a run streaming events", 0, { stream_mode: ["events"] }],
  ["a run streaming messages", 0, { stream_mode: ["messages"] }],
  ["a run streaming lifecycle", 0, { stream_mode: ["lifecycle"] }],
  [
    "a run streaming lifecycle with subgraphs",
    3,
    { stream_mode: ["lifecycle"], subgraphs: true },
  ],
])("%s marks %i root checkpoints in its log", async (_, marks, kwargs) => {
  const { ops, createRun } = await startQueue();
  const mark = vi.spyOn(ops.runs.stream, "mark");
  const run = await createRun({ input: { delay: 0 }, ...kwargs });

  await ops.runs.wait(
    run.run_id,
    kwargs.temporary ? undefined : run.thread_id,
    undefined
  );
  expect(mark).toHaveBeenCalledTimes(marks);
});

const alice: AuthContext = {
  user: {
    identity: "alice",
    permissions: ["me"],
    display_name: "alice",
    is_authenticated: true,
  },
  scopes: ["me"],
};

it.each<
  [
    string,
    (run: Run) => [string, string | undefined, AuthContext | undefined],
    unknown[],
  ]
>([
  [
    "a run through another thread",
    (run) => [run.run_id, uuid7(), undefined],
    [{ event: "error", data: "Run not found" }],
  ],
  [
    "a run through a thread the caller can't read",
    (run) => [run.run_id, run.thread_id, alice],
    [
      {
        event: "error",
        data: { error: "Error", message: "404: Thread not found" },
      },
    ],
  ],
  ["a hidden run by id", (run) => [run.run_id, undefined, alice], []],
  ["an unknown run by id", () => [uuid7(), undefined, alice], []],
  [
    "an unknown run by id without auth",
    () => [uuid7(), undefined, undefined],
    [],
  ],
])("a join of %s ends without creating a log", async (_, target, events) => {
  const { ops, createRun } = await openOps();
  const [runId, threadId, auth] = target(
    await createRun({ input: { delay: 0 } })
  );
  const options =
    threadId == null
      ? { lastEventId: "-1", ignore404: true, checkRunAccess: true }
      : { lastEventId: "-1" };

  expect(
    await gatherIterator(ops.runs.stream.join(runId, threadId, options, auth))
  ).toEqual(events);
  expect(StreamManager.readers.get(runId), "the run's log").toBeUndefined();
});

it("a join of a finished run whose log was freed ends at once without creating a log", async () => {
  vi.useFakeTimers();
  const { ops, createRun } = await openOps();
  const run = await createRun({ input: { delay: 0 } });
  await runOnce(ops, run);
  vi.advanceTimersByTime(RUN_LOG_GRACE_MS);

  const events = gatherIterator(
    ops.runs.stream.join(
      run.run_id,
      run.thread_id,
      { lastEventId: "-1" },
      undefined
    )
  );
  await vi.advanceTimersByTimeAsync(0);
  expect(StreamManager.readers.get(run.run_id), "the run's log").toBeUndefined();
  expect(await Promise.race([events, "still waiting"])).toEqual([]);
});

it.each(["pending", "running"] as const)(
  "a join of a %s run gets the run's events",
  async (status) => {
    vi.useFakeTimers();
    const { ops, createRun } = await openOps();
    const run = await createRun({ input: { delay: 0 } });
    await ops.runs.setStatus(run.run_id, status);
    const join = ops.runs.stream.join(
      run.run_id,
      run.thread_id,
      { lastEventId: "-1" },
      undefined
    );
    const first = join.next();
    await vi.advanceTimersByTimeAsync(0);
    expect(StreamManager.readers.get(run.run_id), "the run's log").toBeDefined();

    await ops.runs.stream.publish({
      runId: run.run_id,
      resumable: false,
      event: "values",
      data: { delay: 0 },
    });
    expect((await first).value).toMatchObject({
      event: "values",
      data: { delay: 0 },
    });
    await join.return(undefined);
  }
);

it("a wait reads a finished stateless run deleted with its thread during its grace period", async () => {
  vi.useFakeTimers();
  const { ops, createRun } = await openOps();
  const run = await createRun({ input: { delay: 0 }, temporary: true });
  await runOnce(ops, run, () => ops.threads.delete(run.thread_id, undefined));

  const result = ops.runs.wait(run.run_id, undefined, undefined);
  await vi.advanceTimersByTimeAsync(500);
  expect(await result).toEqual({ delay: 0 });
});

it.each<[string, boolean]>([
  ["run", false],
  ["stateless run", true],
])(
  "frees the log a join made for a pending %s after it is cancelled",
  async (_, temporary) => {
    vi.useFakeTimers();
    const { ops, createRun } = await openOps();
    const run = await createRun({ input: { delay: 0 }, temporary });
    const events = gatherIterator(
      ops.runs.stream.join(
        run.run_id,
        undefined,
        { lastEventId: "-1", ignore404: true },
        undefined
      )
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(StreamManager.readers.get(run.run_id), "the run's log").toBeDefined();

    await ops.runs.cancel(
      run.thread_id,
      [run.run_id],
      { action: "interrupt" },
      undefined
    );
    vi.advanceTimersByTime(RUN_LOG_GRACE_MS);
    expect(
      StreamManager.readers.get(run.run_id),
      "the log after the grace period"
    ).toBeUndefined();
    expect(await events).toEqual([]);
  }
);

async function runOnThread(
  ops: FileSystemOps,
  threadId: string,
  graphId: string,
  kwargs: RunKwargs,
  options?: {
    multitaskStrategy?: "interrupt" | "rollback";
    afterSeconds?: number;
  }
) {
  const [run] = await ops.runs.put(
    uuid7(),
    getAssistantId(graphId),
    kwargs,
    { threadId, ...options },
    undefined
  );
  return run;
}

const UNKNOWN_ID = "0".repeat(32);

it("keeps a thread waiting when strict resume refuses an answer", async () => {
  const { ops, statusOf } = await startQueue();
  const { thread_id } = await ops.threads.put(
    uuid7(),
    { if_exists: "raise" },
    undefined
  );

  const asked = await runOnThread(ops, thread_id, "ask_twice", { input: {} });
  await expect.poll(() => statusOf(asked), { timeout: 5_000 }).toBe("success");
  const before = await ops.threads.get(thread_id, undefined);
  expect(before.status).toBe("interrupted");

  const refused = await runOnThread(ops, thread_id, "ask_twice", {
    command: { resume: { [UNKNOWN_ID]: "x" } },
    strict_resume: true,
  });
  await expect.poll(() => statusOf(refused), { timeout: 5_000 }).toBe("error");
  const after = await ops.threads.get(thread_id, undefined);
  expect([after.status, after.values, after.interrupts]).toEqual([
    "interrupted",
    before.values,
    before.interrupts,
  ]);
  const events = await gatherIterator(
    ops.runs.stream.join(
      refused.run_id,
      thread_id,
      { lastEventId: "-1" },
      undefined
    )
  );
  const pendingIds = (
    Object.values(before.interrupts ?? {}).flat() as { id: string }[]
  )
    .map(({ id }) => id)
    .sort();
  expect(events.find(({ event }) => event === "error")?.data).toEqual({
    error: "UnknownInterruptError",
    message: `Unknown or already-consumed interrupt: ${UNKNOWN_ID}`,
    reason: "not_pending",
    interrupt_ids: [UNKNOWN_ID],
    pending_ids: pendingIds,
  });

  const resumed = await runOnThread(ops, thread_id, "ask_twice", {
    command: {
      resume: Object.fromEntries(pendingIds.map((id) => [id, "yes"])),
    },
  });
  await expect
    .poll(() => statusOf(resumed), { timeout: 5_000 })
    .toBe("success");
  expect((await ops.threads.get(thread_id, undefined)).values).toEqual({
    log: ["a:yes", "b:yes"],
  });
});

it("applies strict resume to an `interrupt` run that cancelled nothing", async () => {
  const { ops, statusOf } = await startQueue();
  const { thread_id } = await ops.threads.put(
    uuid7(),
    { if_exists: "raise" },
    undefined
  );
  const asked = await runOnThread(ops, thread_id, "ask_twice", { input: {} });
  await expect.poll(() => statusOf(asked), { timeout: 5_000 }).toBe("success");

  const refused = await runOnThread(
    ops,
    thread_id,
    "ask_twice",
    { command: { resume: "yes" }, strict_resume: true },
    { multitaskStrategy: "interrupt" }
  );
  await expect.poll(() => statusOf(refused), { timeout: 5_000 }).toBe("error");
  const events = await gatherIterator(
    ops.runs.stream.join(
      refused.run_id,
      thread_id,
      { lastEventId: "-1" },
      undefined
    )
  );
  expect(events.find(({ event }) => event === "error")?.data).toMatchObject({
    error: "UnknownInterruptError",
    reason: "ambiguous",
  });
});

it("skips strict resume for a run that cancelled one in flight", async () => {
  const { ops, statusOf } = await startQueue();
  const { thread_id } = await ops.threads.put(
    uuid7(),
    { if_exists: "raise" },
    undefined
  );
  const asked = await runOnThread(ops, thread_id, "ask_twice", { input: {} });
  await expect.poll(() => statusOf(asked), { timeout: 5_000 }).toBe("success");
  const queued = await runOnThread(
    ops,
    thread_id,
    "ask_twice",
    { input: {} },
    { afterSeconds: 3600 }
  );

  const resumed = await runOnThread(
    ops,
    thread_id,
    "ask_twice",
    { command: { resume: "yes" }, strict_resume: true },
    { multitaskStrategy: "interrupt" }
  );
  expect(resumed.kwargs.strict_resume).toBeUndefined();
  await ops.runs.cancel(
    thread_id,
    [queued.run_id],
    { action: "interrupt" },
    undefined
  );
  await expect
    .poll(() => statusOf(resumed), { timeout: 5_000 })
    .toBe("success");
  expect((await ops.threads.get(thread_id, undefined)).values).toEqual({
    log: ["a:yes", "b:yes"],
  });
});

it("keeps a failed thread `error` when strict resume refuses an answer", async () => {
  const { ops, statusOf } = await startQueue();
  const { thread_id } = await ops.threads.put(
    uuid7(),
    { if_exists: "raise" },
    undefined
  );

  const failed = await runOnThread(ops, thread_id, "error", {
    input: { messages: [] },
  });
  await expect.poll(() => statusOf(failed), { timeout: 5_000 }).toBe("error");

  const refused = await runOnThread(ops, thread_id, "error", {
    command: { resume: { [UNKNOWN_ID]: "x" } },
    strict_resume: true,
  });
  await expect.poll(() => statusOf(refused), { timeout: 5_000 }).toBe("error");
  expect((await ops.threads.get(thread_id, undefined)).status).toBe("error");
});

it("doesn't refuse a stale answer from a run that didn't ask for strict resume", async () => {
  const { ops, statusOf } = await startQueue();
  const { thread_id } = await ops.threads.put(
    uuid7(),
    { if_exists: "raise" },
    undefined
  );
  const asked = await runOnThread(ops, thread_id, "ask_twice", { input: {} });
  await expect.poll(() => statusOf(asked), { timeout: 5_000 }).toBe("success");

  const stale = await runOnThread(ops, thread_id, "ask_twice", {
    command: { resume: { [UNKNOWN_ID]: "x" } },
    config: { configurable: { __pregel_strict_resume: true } },
  });
  await expect.poll(() => statusOf(stale), { timeout: 5_000 }).toBe("success");
  expect((await ops.threads.get(thread_id, undefined)).status).toBe(
    "interrupted"
  );
});

type ThreadEvent = { id?: string; event: string; data: unknown };

async function take(reader: AsyncGenerator<ThreadEvent>, count: number) {
  const events: ThreadEvent[] = [];
  for (let i = 0; i < count; i += 1) {
    events.push((await reader.next()).value as ThreadEvent);
  }
  return events;
}

async function openThreadLog() {
  const opened = await openOps();
  const threadId = uuid7();
  const runId = uuid7();
  const publish = (data: unknown) =>
    opened.ops.runs.stream.publish({
      runId,
      threadId,
      resumable: false,
      event: "values",
      data,
    });
  const read = (lastEventId?: string) =>
    opened.ops.threads.stream.join(threadId, { lastEventId }, undefined);
  return { ...opened, threadId, publish, read };
}

it("a thread reader gets each event once and in order while events keep publishing", async () => {
  const { publish, read } = await openThreadLog();
  await publish(1);
  const reader = await read("-");
  await publish(2);
  const events = [(await reader.next()).value as ThreadEvent];
  await publish(3);
  events.push(...(await take(reader, 2)));

  expect(events.map(({ data }) => data)).toEqual([1, 2, 3]);
  const ids = events.map(({ id }) => Number(id));
  expect(ids, "ids rise").toEqual([...ids].sort((a, b) => a - b));
  expect(new Set(ids).size, "ids are distinct").toBe(3);
});

it("two readers of a thread each get every event", async () => {
  const { publish, read } = await openThreadLog();
  const first = await read();
  const second = await read();
  await publish(1);
  await publish(2);

  const events = await take(first, 2);
  expect(events.map(({ data }) => data)).toEqual([1, 2]);
  expect(await take(second, 2)).toEqual(events);
});

it.each<[string, (ids: string[]) => string | undefined, unknown[]]>([
  ["no Last-Event-ID", () => undefined, ["live"]],
  ["-", () => "-", ["c", "d", "live"]],
  ["0", () => "0", ["c", "d", "live"]],
  ["-1", () => "-1", ["c", "d", "live"]],
  ["the thread's last id", ([, , , d]) => d, ["live"]],
  ["a kept event's id", ([, , c]) => c, ["d", "live"]],
  ["the newest dropped id", ([, b]) => b, ["c", "d", "live"]],
  [
    "an id older than a dropped event",
    ([a]) => a,
    [{ gap: "expired" }, "c", "d", "live"],
  ],
  [
    "an id below the process's first id",
    () => "1",
    [{ gap: "expired" }, "c", "d", "live"],
  ],
  [
    "an id above the thread's last id",
    ([, , , d]) => String(Number(d) + 1),
    [{ gap: "unknown_id" }, "c", "d", "live"],
  ],
])(
  "a thread reader resuming from %s gets the events after it",
  async (_, lastEventId, expected) => {
    vi.useFakeTimers();
    const { publish, read } = await openThreadLog();
    const all = await read("-");
    await publish("a");
    await publish("b");
    vi.advanceTimersByTime(RESUMABLE_STREAM_TTL_MS / 2);
    await publish("c");
    await publish("d");
    const ids = (await take(all, 4)).map(({ id }) => id as string);
    vi.advanceTimersByTime(RESUMABLE_STREAM_TTL_MS / 2);

    const reader = await read(lastEventId(ids));
    await publish("live");
    const events = await take(reader, expected.length);
    expect(
      events.map(({ id, event, data }) =>
        event === "gap"
          ? { gap: (data as { reason: string }).reason, id }
          : data
      )
    ).toEqual(expected);
  }
);

const readable = ({ event, data }: ThreadEvent) =>
  event === "gap" ? { gap: (data as { reason: string }).reason } : data;

it("drops a quiet thread's log a TTL after its events expire", async () => {
  vi.useFakeTimers();
  const { threadId, publish } = await openThreadLog();
  await publish("a");

  vi.advanceTimersByTime(RESUMABLE_STREAM_TTL_MS - 1);
  expect(ThreadStreamManager.logs.get(threadId)?.events).toHaveLength(1);
  vi.advanceTimersByTime(1);
  expect(
    ThreadStreamManager.logs.get(threadId)?.events,
    "the thread's events after the TTL"
  ).toEqual([]);
  vi.advanceTimersByTime(RESUMABLE_STREAM_TTL_MS - 1);
  expect(
    ThreadStreamManager.logs.has(threadId),
    "the log just before a second TTL"
  ).toBe(true);
  vi.advanceTimersByTime(1);
  expect(
    ThreadStreamManager.logs.has(threadId),
    "the log after a second TTL"
  ).toBe(false);
});

it("keeps an emptied thread log while a reader is on it", async () => {
  vi.useFakeTimers();
  const { threadId, publish, read } = await openThreadLog();
  const reader = await read("-");
  await publish("a");
  await take(reader, 1);
  const log = ThreadStreamManager.logs.get(threadId);
  vi.advanceTimersByTime(2 * RESUMABLE_STREAM_TTL_MS);

  expect(ThreadStreamManager.logs.get(threadId)).toBe(log);
  await publish("b");
  expect((await take(reader, 1)).map(readable)).toEqual(["b"]);
});

it("keeps a thread log for a reader that hasn't pulled from it yet", async () => {
  vi.useFakeTimers();
  const { threadId, publish, read } = await openThreadLog();
  await publish("a");
  const reader = await read("-");
  const log = ThreadStreamManager.logs.get(threadId);
  vi.advanceTimersByTime(2 * RESUMABLE_STREAM_TTL_MS);

  expect(ThreadStreamManager.logs.get(threadId)).toBe(log);
  await publish("b");
  expect((await take(reader, 2)).map(readable)).toEqual([
    { gap: "expired" },
    "b",
  ]);
});

it("drops a thread's empty log a TTL after its last reader leaves", async () => {
  vi.useFakeTimers();
  const { ops, threadId } = await openThreadLog();
  const join = (signal: AbortSignal) =>
    ops.threads.stream.join(
      threadId,
      { lastEventId: undefined, signal },
      undefined
    );
  const first = new AbortController();
  const second = new AbortController();
  const firstEvents = gatherIterator(await join(first.signal));
  const secondEvents = gatherIterator(await join(second.signal));
  const log = ThreadStreamManager.logs.get(threadId);

  first.abort();
  expect(await firstEvents).toEqual([]);
  vi.advanceTimersByTime(RESUMABLE_STREAM_TTL_MS);
  expect(
    ThreadStreamManager.logs.get(threadId),
    "the log a TTL after one of its two readers left"
  ).toBe(log);
  second.abort();
  expect(await secondEvents).toEqual([]);
  vi.advanceTimersByTime(RESUMABLE_STREAM_TTL_MS - 1);
  expect(
    ThreadStreamManager.logs.get(threadId),
    "the log just before a TTL after its last reader left"
  ).toBe(log);
  vi.advanceTimersByTime(1);
  expect(
    ThreadStreamManager.logs.has(threadId),
    "the log a TTL after its last reader left"
  ).toBe(false);
});

it("a reader back within a TTL of leaving an emptied thread log resumes without a gap", async () => {
  vi.useFakeTimers();
  const { publish, read } = await openThreadLog();
  const reader = await read("-");
  await publish("a");
  const [{ id }] = await take(reader, 1);
  vi.advanceTimersByTime(RESUMABLE_STREAM_TTL_MS);
  await reader.return(undefined);
  vi.advanceTimersByTime(RESUMABLE_STREAM_TTL_MS - 1);

  const resumed = await read(id);
  await publish("b");
  expect((await take(resumed, 1)).map(readable)).toEqual(["b"]);
});

it("a reader resuming from an event of a thread log that went gets an expired gap", async () => {
  vi.useFakeTimers();
  const { threadId, publish, read } = await openThreadLog();
  const reader = await read("-");
  await publish("a");
  const [{ id }] = await take(reader, 1);
  await reader.return(undefined);
  vi.advanceTimersByTime(2 * RESUMABLE_STREAM_TTL_MS);
  expect(ThreadStreamManager.logs.has(threadId)).toBe(false);

  await publish("b");
  const resumed = await read(id);
  expect((await take(resumed, 1)).map(readable), "the first event").toEqual([
    { gap: "expired" },
  ]);
  expect((await take(resumed, 1)).map(readable)).toEqual(["b"]);
});

it.each<[string, (ops: FileSystemOps, threadId: string) => Promise<unknown>]>([
  [
    "the thread is deleted",
    (ops, threadId) => ops.threads.delete(threadId, undefined),
  ],
  ["the threads are truncated", (ops) => ops.truncate({ threads: true })],
  [
    "its assistant is deleted with its threads",
    (ops) => ops.assistants.delete(getAssistantId("delay"), true, undefined),
  ],
])(
  "ends a thread's open streams and drops its log when %s",
  async (_, remove) => {
    const { ops, createRun } = await openOps();
    const run = await createRun(
      { input: { delay: 0 } },
      { afterSeconds: 3600 }
    );
    await ops.runs.stream.publish({
      runId: run.run_id,
      threadId: run.thread_id,
      resumable: false,
      event: "values",
      data: {},
    });
    const events = gatherIterator(
      await ops.threads.stream.join(
        run.thread_id,
        { lastEventId: undefined },
        undefined
      )
    );

    await remove(ops, run.thread_id);
    expect(await events).toEqual([]);
    expect(ThreadStreamManager.logs.has(run.thread_id)).toBe(false);
  }
);

it("a stateless run's events never reach its thread's stream", async () => {
  const { ops, createRun } = await startQueue();
  const run = await createRun(
    { input: { delay: 0 }, temporary: true },
    { afterSeconds: 1 }
  );
  const events = gatherIterator(
    await ops.threads.stream.join(
      run.thread_id,
      { lastEventId: "-" },
      undefined
    )
  );

  expect(await events).toEqual([]);
});

async function watchThread(ops: FileSystemOps) {
  const { thread_id } = await ops.threads.put(
    uuid7(),
    { if_exists: "raise" },
    undefined
  );
  const reader = await ops.threads.stream.join(
    thread_id,
    { lastEventId: undefined },
    undefined
  );
  const statusesOnRunDone = async (run: Run) => {
    for (;;) {
      const [{ event, data }] = await take(reader, 1);
      if (
        event === "metadata" &&
        (data as { status?: string }).status === "run_done"
      ) {
        expect(data).toEqual({ run_id: run.run_id, status: "run_done" });
        const stored = await ops.runs.get(run.run_id, thread_id, undefined);
        const thread = await ops.threads.get(thread_id, undefined);
        return { run: stored?.status, thread: thread.status };
      }
    }
  };
  return { thread_id, statusesOnRunDone };
}

it.each<[string, string, RunKwargs, { run?: string; thread: string }]>([
  [
    "succeeds",
    "delay",
    { input: { delay: 0 } },
    { run: "success", thread: "idle" },
  ],
  [
    "fails",
    "error",
    { input: { messages: [] } },
    { run: "error", thread: "error" },
  ],
])(
  "publishes run_done on a thread after a run that %s and its thread show it ended",
  async (_, graphId, kwargs, statuses) => {
    const { ops } = await startQueue();
    const { thread_id, statusesOnRunDone } = await watchThread(ops);
    const run = await runOnThread(ops, thread_id, graphId, kwargs);

    expect(await statusesOnRunDone(run)).toEqual(statuses);
  }
);

it.each<["interrupt" | "rollback", { run?: string; thread: string }]>([
  ["interrupt", { run: "interrupted", thread: "idle" }],
  ["rollback", { run: undefined, thread: "idle" }],
])(
  "publishes run_done on a thread after a run cancelled with %s and its thread show it ended",
  async (action, statuses) => {
    const { ops, statusOf } = await startQueue();
    const { thread_id, statusesOnRunDone } = await watchThread(ops);
    const run = await runOnThread(ops, thread_id, "delay", {
      input: { delay: 5_000 },
    });
    await expect.poll(() => statusOf(run), { timeout: 3_000 }).toBe("running");
    await ops.runs.cancel(thread_id, [run.run_id], { action }, undefined);

    expect(await statusesOnRunDone(run)).toEqual(statuses);
  }
);

it("publishes run_done on a thread after strict resume refuses an answer and the thread shows it waiting", async () => {
  const { ops } = await startQueue();
  const { thread_id, statusesOnRunDone } = await watchThread(ops);
  const asked = await runOnThread(ops, thread_id, "ask_twice", { input: {} });
  expect(await statusesOnRunDone(asked)).toEqual({
    run: "success",
    thread: "interrupted",
  });

  const refused = await runOnThread(ops, thread_id, "ask_twice", {
    command: { resume: { [UNKNOWN_ID]: "x" } },
    strict_resume: true,
  });
  expect(await statusesOnRunDone(refused)).toEqual({
    run: "error",
    thread: "interrupted",
  });
});

it("publishes run_done on a thread after a run whose thread status write fails", async () => {
  vi.spyOn(logger, "error").mockImplementation(() => logger);
  const { ops } = await startQueue();
  const { thread_id, statusesOnRunDone } = await watchThread(ops);
  vi.spyOn(ops.threads, "setStatus").mockRejectedValue(new Error("disk full"));
  const run = await runOnThread(ops, thread_id, "delay", {
    input: { delay: 0 },
  });

  expect(await statusesOnRunDone(run)).toEqual({
    run: "success",
    thread: "busy",
  });
});
