import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { streamSSE } from "hono/streaming";
import { v7 as uuid7 } from "@langchain/core/utils/uuid";
import { z } from "zod/v3";
import type { AuthContext } from "../auth/index.mjs";
import { getAssistantId } from "../graph/load.mjs";
import { logError, logger } from "../logging.mjs";
import { inNamespaces } from "../namespaces.mjs";
import * as schemas from "../schemas.mjs";
import { runs, threads } from "../storage/context.mjs";
import type { Run, RunKwargs, RunsStreamRepo } from "../storage/types.mjs";
import { matchesStreamMode } from "../stream.mjs";
import {
  getDisconnectAbortSignal,
  jsonExtra,
  waitKeepAlive,
} from "../utils/hono.mjs";
import {
  applyAuthToRunConfig,
  applyRequestHeadersToRunConfig,
} from "../utils/run-auth.mjs";
import { serialiseAsDict } from "../utils/serde.mjs";

const api = new Hono();

// Ends a run stream with `end` and the run's final status. A stateless run's
// worker sends its own `end`, since the run is deleted with its thread.
async function* joinWithEnd(
  ...[runId, threadId, options, auth]: Parameters<RunsStreamRepo["join"]>
) {
  for await (const event of runs().stream.join(
    runId,
    threadId,
    options,
    auth
  )) {
    // The interrupts a run answers are for the protocol's thread clients.
    if (event.event === "interrupts") continue;
    yield event;
    if (event.event === "end") return;
  }
  const run = await runs().get(runId, threadId, auth);
  if (run != null && run.status !== "pending" && run.status !== "running") {
    yield { event: "end", data: { run_id: run.run_id, status: run.status } };
  }
}

const createValidRun = async (
  threadId: string | undefined,
  payload: z.infer<typeof schemas.RunCreate>,
  kwargs: {
    auth: AuthContext | undefined;
    headers: Headers | undefined;
  }
): Promise<Run> => {
  const { assistant_id: assistantId, ...run } = payload;
  const { auth, headers } = kwargs ?? {};
  const runId = uuid7();

  const streamMode = Array.isArray(payload.stream_mode)
    ? payload.stream_mode
    : payload.stream_mode != null
      ? [payload.stream_mode]
      : [];
  if (streamMode.length === 0) streamMode.push("values");

  const multitaskStrategy = payload.multitask_strategy ?? "enqueue";
  const preventInsertInInflight = multitaskStrategy === "reject";

  const config: RunKwargs["config"] = { ...run.config };

  if (run.checkpoint_id) {
    config.configurable ??= {};
    config.configurable.checkpoint_id = run.checkpoint_id;
  }

  if (run.checkpoint) {
    config.configurable ??= {};
    Object.assign(config.configurable, run.checkpoint);
  }

  if (run.langsmith_tracer) {
    config.configurable ??= {};
    Object.assign(config.configurable, {
      langsmith_project: run.langsmith_tracer.project_name,
      langsmith_example_id: run.langsmith_tracer.example_id,
    });
  }

  applyRequestHeadersToRunConfig(config, headers);
  const userId = applyAuthToRunConfig(config, auth);

  let feedbackKeys =
    run.feedback_keys != null
      ? Array.isArray(run.feedback_keys)
        ? run.feedback_keys
        : [run.feedback_keys]
      : undefined;
  if (!feedbackKeys?.length) feedbackKeys = undefined;

  const [first, ...inflight] = await runs().put(
    runId,
    getAssistantId(assistantId),
    {
      input: run.input,
      command: run.command,
      config,
      context: run.context,
      stream_mode: streamMode,
      interrupt_before: run.interrupt_before,
      interrupt_after: run.interrupt_after,
      webhook: run.webhook,
      feedback_keys: feedbackKeys,
      temporary:
        threadId == null && (run.on_completion ?? "delete") === "delete",
      subgraphs: run.stream_subgraphs ?? false,
      resumable: run.stream_resumable ?? false,
      ...(run.strict_resume ? { strict_resume: true } : {}),
    },
    {
      threadId,
      userId,
      metadata: run.metadata,
      status: "pending",
      multitaskStrategy,
      preventInsertInInflight,
      afterSeconds: payload.after_seconds,
      ifNotExists: payload.if_not_exists,
    },
    auth
  );

  if (first?.run_id === runId) {
    logger.info("Created run", { run_id: runId, thread_id: threadId });
    if (
      (multitaskStrategy === "interrupt" || multitaskStrategy === "rollback") &&
      inflight.length > 0
    ) {
      try {
        await runs().cancel(
          threadId,
          inflight.map((run) => run.run_id),
          { action: multitaskStrategy },
          auth
        );
      } catch (error) {
        logger.warn(
          "Failed to cancel inflight runs, might be already cancelled",
          {
            error,
            run_ids: inflight.map((run) => run.run_id),
            thread_id: threadId,
          }
        );
      }
    }

    return first;
  } else if (multitaskStrategy === "reject") {
    throw new HTTPException(422, {
      message:
        "Thread is already running a task. Wait for it to finish or choose a different multitask strategy.",
    });
  }

  throw new HTTPException(500, {
    message: "Unreachable state when creating run",
  });
};

api.post("/runs/crons", zValidator("json", schemas.CronCreate), async () => {
  // Create Thread Cron
  throw new HTTPException(500, { message: "Not implemented" });
});

api.post(
  "/runs/crons/search",
  zValidator("json", schemas.CronSearch),
  async () => {
    // Search Crons
    throw new HTTPException(500, { message: "Not implemented" });
  }
);

api.delete(
  "/runs/crons/:cron_id",
  zValidator("param", z.object({ cron_id: z.string().uuid() })),
  async () => {
    // Delete Cron
    throw new HTTPException(500, { message: "Not implemented" });
  }
);

api.post(
  "/threads/:thread_id/runs/crons",
  zValidator("param", z.object({ thread_id: z.string().uuid() })),
  zValidator("json", schemas.CronCreate),
  async () => {
    // Create Thread Cron
    throw new HTTPException(500, { message: "Not implemented" });
  }
);

api.post(
  "/runs/stream",
  zValidator("query", schemas.RunStreamQuery),
  zValidator("json", schemas.RunCreate),
  async (c) => {
    // Stream Stateless Run
    const payload = c.req.valid("json");
    const keep = inNamespaces(c.req.valid("query").namespace);

    const run = await createValidRun(undefined, payload, {
      auth: c.var.auth,
      headers: c.req.raw.headers,
    });

    c.header("Content-Location", `/runs/${run.run_id}`);
    return streamSSE(c, async (stream) => {
      const cancelOnDisconnect =
        payload.on_disconnect === "cancel"
          ? getDisconnectAbortSignal(c, stream)
          : undefined;

      try {
        for await (const { event, data } of joinWithEnd(
          run.run_id,
          undefined,
          {
            signal: cancelOnDisconnect,
            cancelOnDisconnect: cancelOnDisconnect != null,
            lastEventId: "-1",
            ignore404: true,
          },
          c.var.auth
        )) {
          if (keep && !keep({ event, data })) continue;
          await stream.writeSSE({ data: serialiseAsDict(data), event });
        }
      } catch (error) {
        logError(error, { prefix: "Error streaming run" });
      }
    });
  }
);

// TODO: port to Python API
api.get(
  "/runs/:run_id/stream",
  zValidator("param", z.object({ run_id: z.string().uuid() })),
  zValidator("query", schemas.JoinStreamQuery),
  async (c) => {
    const { run_id } = c.req.valid("param");
    const query = c.req.valid("query");
    const keep = inNamespaces(query.namespace);

    const lastEventId = c.req.header("Last-Event-ID") || undefined;
    c.header("Content-Location", `/runs/${run_id}`);
    return streamSSE(c, async (stream) => {
      const cancelOnDisconnect = query.cancel_on_disconnect
        ? getDisconnectAbortSignal(c, stream)
        : undefined;

      try {
        for await (const { id, event, data } of joinWithEnd(
          run_id,
          undefined,
          {
            signal: cancelOnDisconnect,
            cancelOnDisconnect: cancelOnDisconnect != null,
            lastEventId,
            checkpointId: query.checkpoint_id,
            ignore404: true,
            checkRunAccess: true,
          },
          c.var.auth
        )) {
          if (!matchesStreamMode(event, query.stream_mode)) continue;
          if (keep && !keep({ event, data })) continue;
          await stream.writeSSE({ id, data: serialiseAsDict(data), event });
        }
      } catch (error) {
        logError(error, { prefix: "Error streaming run" });
      }
    });
  }
);

api.post("/runs/wait", zValidator("json", schemas.RunCreate), async (c) => {
  // Wait Stateless Run
  const payload = c.req.valid("json");
  const run = await createValidRun(undefined, payload, {
    auth: c.var.auth,
    headers: c.req.raw.headers,
  });
  c.header("Content-Location", `/runs/${run.run_id}`);
  return waitKeepAlive(c, runs().wait(run.run_id, undefined, c.var.auth));
});

api.post("/runs", zValidator("json", schemas.RunCreate), async (c) => {
  // Create Stateless Run
  const payload = c.req.valid("json");
  const run = await createValidRun(undefined, payload, {
    auth: c.var.auth,
    headers: c.req.raw.headers,
  });
  c.header("Content-Location", `/runs/${run.run_id}`);
  return jsonExtra(c, run);
});

api.post(
  "/runs/batch",
  zValidator("json", schemas.RunBatchCreate),
  async (c) => {
    // Batch Runs
    const payload = c.req.valid("json");
    const runs = await Promise.all(
      payload.map((run) =>
        createValidRun(undefined, run, {
          auth: c.var.auth,
          headers: c.req.raw.headers,
        })
      )
    );
    return jsonExtra(c, runs);
  }
);

api.get(
  "/threads/:thread_id/runs",
  zValidator("param", z.object({ thread_id: z.string().uuid() })),
  zValidator(
    "query",
    z.object({
      limit: z.coerce.number().nullish(),
      offset: z.coerce.number().nullish(),
      status: z.string().nullish(),
      metadata: z.record(z.string(), z.unknown()).nullish(),
    })
  ),
  async (c) => {
    // List runs
    const { thread_id } = c.req.valid("param");
    const { limit, offset, status, metadata } = c.req.valid("query");

    const [runsResponse] = await Promise.all([
      runs().search(thread_id, { limit, offset, status, metadata }, c.var.auth),
      threads().get(thread_id, c.var.auth),
    ]);

    return jsonExtra(c, runsResponse);
  }
);

api.post(
  "/threads/:thread_id/runs",
  zValidator("param", z.object({ thread_id: z.string().uuid() })),
  zValidator("json", schemas.RunCreate),
  async (c) => {
    // Create Run
    const { thread_id } = c.req.valid("param");
    const payload = c.req.valid("json");

    const run = await createValidRun(thread_id, payload, {
      auth: c.var.auth,
      headers: c.req.raw.headers,
    });
    c.header("Content-Location", `/threads/${thread_id}/runs/${run.run_id}`);
    return jsonExtra(c, run);
  }
);

api.post(
  "/threads/:thread_id/runs/stream",
  zValidator("param", z.object({ thread_id: z.string().uuid() })),
  zValidator("query", schemas.RunStreamQuery),
  zValidator("json", schemas.RunCreate),
  async (c) => {
    // Stream Run
    const { thread_id } = c.req.valid("param");
    const payload = c.req.valid("json");
    const keep = inNamespaces(c.req.valid("query").namespace);

    const run = await createValidRun(thread_id, payload, {
      auth: c.var.auth,
      headers: c.req.raw.headers,
    });

    c.header("Content-Location", `/threads/${thread_id}/runs/${run.run_id}`);
    return streamSSE(c, async (stream) => {
      const cancelOnDisconnect =
        payload.on_disconnect === "cancel"
          ? getDisconnectAbortSignal(c, stream)
          : undefined;

      try {
        for await (const { id, event, data } of joinWithEnd(
          run.run_id,
          thread_id,
          {
            signal: cancelOnDisconnect,
            cancelOnDisconnect: cancelOnDisconnect != null,
            lastEventId: "-1",
          },
          c.var.auth
        )) {
          if (keep && !keep({ event, data })) continue;
          await stream.writeSSE({ id, data: serialiseAsDict(data), event });
        }
      } catch (error) {
        logError(error, { prefix: "Error streaming run" });
      }
    });
  }
);

api.post(
  "/threads/:thread_id/runs/wait",
  zValidator("param", z.object({ thread_id: z.string().uuid() })),
  zValidator("json", schemas.RunCreate),
  async (c) => {
    // Wait Run
    const { thread_id } = c.req.valid("param");
    const payload = c.req.valid("json");

    const run = await createValidRun(thread_id, payload, {
      auth: c.var.auth,
      headers: c.req.raw.headers,
    });

    c.header("Content-Location", `/threads/${thread_id}/runs/${run.run_id}`);
    return waitKeepAlive(c, runs().join(run.run_id, thread_id, c.var.auth));
  }
);

api.get(
  "/threads/:thread_id/runs/:run_id",
  zValidator(
    "param",
    z.object({ thread_id: z.string().uuid(), run_id: z.string().uuid() })
  ),
  async (c) => {
    const { thread_id, run_id } = c.req.valid("param");
    const [run] = await Promise.all([
      runs().get(run_id, thread_id, c.var.auth),
      threads().get(thread_id, c.var.auth),
    ]);

    if (run == null) throw new HTTPException(404, { message: "Run not found" });
    return jsonExtra(c, run);
  }
);

api.delete(
  "/threads/:thread_id/runs/:run_id",
  zValidator(
    "param",
    z.object({ thread_id: z.string().uuid(), run_id: z.string().uuid() })
  ),
  async (c) => {
    // Delete Run
    const { thread_id, run_id } = c.req.valid("param");
    await runs().delete(run_id, thread_id, c.var.auth);
    return c.body(null, 204);
  }
);

api.get(
  "/threads/:thread_id/runs/:run_id/join",
  zValidator(
    "param",
    z.object({ thread_id: z.string().uuid(), run_id: z.string().uuid() })
  ),
  async (c) => {
    // Join Run Http
    const { thread_id, run_id } = c.req.valid("param");
    return jsonExtra(c, await runs().join(run_id, thread_id, c.var.auth));
  }
);

api.get(
  "/threads/:thread_id/runs/:run_id/stream",
  zValidator(
    "param",
    z.object({ thread_id: z.string().uuid(), run_id: z.string().uuid() })
  ),
  zValidator("query", schemas.JoinStreamQuery),
  async (c) => {
    // Stream Run Http
    const { thread_id, run_id } = c.req.valid("param");
    const { cancel_on_disconnect, checkpoint_id, stream_mode, namespace } =
      c.req.valid("query");
    const keep = inNamespaces(namespace);
    const lastEventId = c.req.header("Last-Event-ID") || undefined;

    const run = await runs().get(run_id, thread_id, c.var.auth);
    if (run == null) throw new HTTPException(404, { message: "Run not found" });

    return streamSSE(c, async (stream) => {
      const signal = cancel_on_disconnect
        ? getDisconnectAbortSignal(c, stream)
        : undefined;

      for await (const { id, event, data } of joinWithEnd(
        run_id,
        thread_id,
        {
          signal,
          cancelOnDisconnect: signal != null,
          lastEventId,
          checkpointId: checkpoint_id,
        },
        c.var.auth
      )) {
        if (!matchesStreamMode(event, stream_mode)) continue;
        if (keep && !keep({ event, data })) continue;
        await stream.writeSSE({ id, data: serialiseAsDict(data), event });
      }
    });
  }
);

api.post(
  "/threads/:thread_id/runs/:run_id/cancel",
  zValidator(
    "param",
    z.object({ thread_id: z.string().uuid(), run_id: z.string().uuid() })
  ),
  zValidator(
    "query",
    z.object({
      wait: z.coerce.boolean().optional().default(false),
      action: z.enum(["interrupt", "rollback"]).optional().default("interrupt"),
    })
  ),
  async (c) => {
    // Cancel Run Http
    const { thread_id, run_id } = c.req.valid("param");
    const { wait, action } = c.req.valid("query");

    await runs().cancel(thread_id, [run_id], { action }, c.var.auth);
    if (wait) {
      // A cancelled pending stateless run is deleted with its thread.
      await runs()
        .join(run_id, thread_id, c.var.auth)
        .catch((error) => {
          if (!(error instanceof HTTPException) || error.status !== 404)
            throw error;
        });
    }
    return c.body(null, wait ? 204 : 202);
  }
);

export default api;
