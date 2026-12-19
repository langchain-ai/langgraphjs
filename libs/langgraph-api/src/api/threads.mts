import { zValidator } from "@hono/zod-validator";

import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { streamSSE } from "hono/streaming";
import { v7 as uuid7 } from "@langchain/core/utils/uuid";

import { z } from "zod/v3";
import * as schemas from "../schemas.mjs";
import { selectThreadState, stateSnapshotToThreadState } from "../state.mjs";
import { threads } from "../storage/context.mjs";
import type { RunnableConfig, ThreadSelectField } from "../storage/types.mjs";
import { jsonExtra } from "../utils/hono.mjs";
import { serialiseAsDict } from "../utils/serde.mjs";

const api = new Hono();

const threadStreamModes = (parse: (value: string) => string[]) =>
  z
    .union([z.string(), z.array(z.string())])
    .optional()
    .transform((value) => [value ?? []].flat().flatMap(parse))
    .pipe(z.array(z.enum(["lifecycle", "run_modes"])));

const LIFECYCLE_EVENTS = new Set(["metadata", "interrupts", "gap"]);

// Threads Routes
api.post("/threads", zValidator("json", schemas.ThreadCreate), async (c) => {
  // Create Thread
  const payload = c.req.valid("json");
  const thread = await threads().put(
    payload.thread_id || uuid7(),
    { metadata: payload.metadata, if_exists: payload.if_exists ?? "raise" },
    c.var.auth
  );

  if (payload.supersteps?.length) {
    await threads().state.bulk(
      { configurable: { thread_id: thread.thread_id } },
      payload.supersteps,
      c.var.auth
    );
  }

  return jsonExtra(c, thread);
});

api.post(
  "/threads/search",
  zValidator("json", schemas.ThreadSearchRequest),
  async (c) => {
    // Search Threads
    const payload = c.req.valid("json");
    const result: unknown[] = [];

    let total = 0;
    for await (const item of threads().search(
      {
        status: payload.status,
        values: payload.values,
        metadata: payload.metadata,
        ids: payload.ids,
        limit: payload.limit ?? 10,
        offset: payload.offset ?? 0,
        sort_by: payload.sort_by ?? "created_at",
        sort_order: payload.sort_order ?? "desc",
        select: payload.select as ThreadSelectField[],
      },
      c.var.auth
    )) {
      result.push(
        Object.fromEntries(
          Object.entries(item.thread).filter(
            ([k]) => !payload.select || payload.select.includes(k)
          )
        )
      );
      // Only set total if it's the first item
      if (total === 0) {
        total = item.total;
      }
    }
    const nextOffset = (payload.offset ?? 0) + total;
    if (total === payload.limit) {
      c.res.headers.set("X-Pagination-Next", nextOffset.toString());
      c.res.headers.set("X-Pagination-Total", (nextOffset + 1).toString());
    } else {
      c.res.headers.set("X-Pagination-Total", nextOffset.toString());
    }
    return jsonExtra(c, result);
  }
);

api.post(
  "/threads/count",
  zValidator("json", schemas.ThreadCountRequest),
  async (c) => {
    const payload = c.req.valid("json");
    const total = await threads().count(payload, c.var.auth);
    return c.json(total);
  }
);

api.get(
  "/threads/:thread_id/state",
  zValidator("param", z.object({ thread_id: z.string().uuid() })),
  zValidator(
    "query",
    z.object({
      subgraphs: schemas.coercedBoolean.optional(),
      select: schemas.ThreadStateSelectQuery,
    })
  ),
  async (c) => {
    // Get Latest Thread State
    const { thread_id } = c.req.valid("param");
    const { subgraphs, select } = c.req.valid("query");

    const state = stateSnapshotToThreadState(
      await threads().state.get(
        { configurable: { thread_id } },
        { subgraphs },
        c.var.auth
      )
    );

    return jsonExtra(c, selectThreadState(state, select));
  }
);

api.post(
  "/threads/:thread_id/state",
  zValidator("param", z.object({ thread_id: z.string().uuid() })),
  zValidator("json", schemas.ThreadStateUpdate),
  async (c) => {
    // Update Thread State
    const { thread_id } = c.req.valid("param");
    const payload = c.req.valid("json");
    const config: RunnableConfig = { configurable: { thread_id } };

    if (payload.checkpoint_id) {
      config.configurable ??= {};
      config.configurable.checkpoint_id = payload.checkpoint_id;
    }
    if (payload.checkpoint) {
      config.configurable ??= {};
      Object.assign(config.configurable, payload.checkpoint);
    }

    const inserted = await threads().state.post(
      config,
      payload.values,
      payload.as_node,
      c.var.auth
    );

    return jsonExtra(c, inserted);
  }
);

api.get(
  "/threads/:thread_id/state/:checkpoint_id",
  zValidator(
    "param",
    z.object({
      thread_id: z.string().uuid(),
      checkpoint_id: z.string().uuid(),
    })
  ),
  zValidator(
    "query",
    z.object({
      subgraphs: schemas.coercedBoolean.optional(),
      select: schemas.ThreadStateSelectQuery,
    })
  ),
  async (c) => {
    // Get Thread State At Checkpoint
    const { thread_id, checkpoint_id } = c.req.valid("param");
    const { subgraphs, select } = c.req.valid("query");
    const state = stateSnapshotToThreadState(
      await threads().state.get(
        { configurable: { thread_id, checkpoint_id } },
        { subgraphs },
        c.var.auth
      )
    );

    return jsonExtra(c, selectThreadState(state, select));
  }
);

api.post(
  "/threads/:thread_id/state/checkpoint",
  zValidator("param", z.object({ thread_id: z.string().uuid() })),
  zValidator(
    "json",
    z.object({
      subgraphs: schemas.coercedBoolean.optional(),
      checkpoint: schemas.CheckpointSchema.nullish(),
      select: z.array(schemas.ThreadStateSelectField).optional(),
    })
  ),
  async (c) => {
    // Get Thread State At Checkpoint Post
    const { thread_id } = c.req.valid("param");
    const { checkpoint, subgraphs, select } = c.req.valid("json");

    const state = stateSnapshotToThreadState(
      await threads().state.get(
        { configurable: { thread_id, ...checkpoint } },
        { subgraphs },
        c.var.auth
      )
    );

    return jsonExtra(c, selectThreadState(state, select));
  }
);

api.get(
  "/threads/:thread_id/history",
  zValidator("param", z.object({ thread_id: z.string().uuid() })),
  zValidator(
    "query",
    z.object({
      limit: z
        .string()
        .optional()
        .default("10")
        .transform((value) => parseInt(value, 10)),
      before: z.string().optional(),
      select: schemas.ThreadStateSelectQuery,
    })
  ),
  async (c) => {
    // Get Thread History
    const { thread_id } = c.req.valid("param");
    const { limit, before, select } = c.req.valid("query");

    const states = await threads().state.list(
      { configurable: { thread_id, checkpoint_ns: "" } },
      { limit, before },
      c.var.auth
    );
    return jsonExtra(
      c,
      states.map((state) =>
        selectThreadState(stateSnapshotToThreadState(state), select)
      )
    );
  }
);

api.post(
  "/threads/:thread_id/history",
  zValidator("param", z.object({ thread_id: z.string().uuid() })),
  zValidator("json", schemas.ThreadHistoryRequest),
  async (c) => {
    // Get Thread History Post
    const { thread_id } = c.req.valid("param");
    const { limit, before, metadata, checkpoint, select } = c.req.valid("json");

    const states = await threads().state.list(
      { configurable: { thread_id, checkpoint_ns: "", ...checkpoint } },
      { limit, before, metadata },
      c.var.auth
    );

    return jsonExtra(
      c,
      states.map((state) =>
        selectThreadState(stateSnapshotToThreadState(state), select)
      )
    );
  }
);

api.get(
  "/threads/:thread_id",
  zValidator("param", z.object({ thread_id: z.string().uuid() })),
  async (c) => {
    // Get Thread
    const { thread_id } = c.req.valid("param");
    return jsonExtra(c, await threads().get(thread_id, c.var.auth));
  }
);

api.delete(
  "/threads/:thread_id",
  zValidator("param", z.object({ thread_id: z.string().uuid() })),
  async (c) => {
    // Delete Thread
    const { thread_id } = c.req.valid("param");
    await threads().delete(thread_id, c.var.auth);
    return new Response(null, { status: 204 });
  }
);

api.patch(
  "/threads/:thread_id",
  zValidator("param", z.object({ thread_id: z.string().uuid() })),
  zValidator("json", schemas.ThreadPatchRequest),
  async (c) => {
    // Patch Thread
    const { thread_id } = c.req.valid("param");
    const { metadata } = c.req.valid("json");
    return jsonExtra(
      c,
      await threads().patch(thread_id, { metadata }, c.var.auth)
    );
  }
);

api.get(
  "/threads/:thread_id/stream",
  zValidator("param", z.object({ thread_id: z.string().uuid() })),
  zValidator(
    "query",
    z.object({
      stream_mode: threadStreamModes(schemas.parseStreamMode),
      stream_modes: threadStreamModes((value) =>
        value.split(",").filter(Boolean)
      ),
    })
  ),
  zValidator(
    "header",
    z.object({
      "last-event-id": z
        .string()
        .regex(/^(-|-?\d+)?$/)
        .optional(),
    })
  ),
  async (c) => {
    const { thread_id } = c.req.valid("param");
    const query = c.req.valid("query");
    const lastEventId = c.req.valid("header")["last-event-id"] || undefined;
    const modes = [...query.stream_mode, ...query.stream_modes];
    const lifecycleOnly =
      modes.length > 0 && modes.every((mode) => mode === "lifecycle");

    const stream = threads().stream;
    if (stream == null) throw new HTTPException(404);
    const events = await stream.join(
      thread_id,
      { lastEventId, signal: c.req.raw.signal },
      c.var.auth
    );

    c.header(
      "Location",
      `/threads/${thread_id}/stream${new URL(c.req.url).search}`
    );
    return streamSSE(c, async (sse) => {
      for await (const { id, event, data } of events) {
        if (lifecycleOnly && !LIFECYCLE_EVENTS.has(event)) continue;
        await sse.writeSSE({ id, event, data: serialiseAsDict(data) });
      }
    });
  }
);

api.post(
  "/threads/:thread_id/copy",
  zValidator("param", z.object({ thread_id: z.string().uuid() })),
  async (c) => {
    // Copy Thread
    const { thread_id } = c.req.valid("param");
    return jsonExtra(c, await threads().copy(thread_id, c.var.auth));
  }
);

export default api;
