import { MemorySaver } from "@langchain/langgraph-checkpoint";
import type { Hono } from "hono";
import { afterEach, expect, it, vi } from "vitest";

import createProtocolApi from "../../src/api/protocol.mjs";
import {
  createEmbedServer,
  type ThreadSaver,
} from "../../src/experimental/embed.mjs";
import { logger } from "../../src/logging.mjs";
import type { Ops } from "../../src/storage/types.mjs";

const THREAD_ID = "00000000-0000-7000-8000-000000000004";
const HOUR_MS = 60 * 60 * 1000;
const upgradeWebSocket = (() => () => new Response()) as never;

const devServer = createProtocolApi(upgradeWebSocket, {} as Ops);
const embedServer = createEmbedServer({
  graph: {},
  threads: {} as ThreadSaver,
  checkpointer: new MemorySaver(),
  upgradeWebSocket,
});

const deprecatedRoutes = (app: Hono) => ({
  "POST /threads/:thread_id/commands": () =>
    app.request(`/threads/${THREAD_ID}/commands`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: 1, method: "run.start", params: {} }),
    }),
  "POST /threads/:thread_id/stream/events": async () => {
    const response = await app.request(`/threads/${THREAD_ID}/stream/events`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ channels: ["values"] }),
    });
    await response.body?.cancel();
    return response;
  },
  "GET /threads/:thread_id/stream/events (WebSocket)": () =>
    app.request(`/threads/${THREAD_ID}/stream/events`),
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("warns once an hour per deprecated route, across the dev and embed servers", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const start = Date.now();
  const warn = vi.spyOn(logger, "warn").mockImplementation(() => logger);
  const dev = deprecatedRoutes(devServer);
  const embed = deprecatedRoutes(embedServer);
  const routes = Object.keys(dev);
  const warnedRoutes = () =>
    warn.mock.calls.map(([message]) =>
      routes.find((route) => String(message).includes(route))
    );

  for (const [route, call] of Object.entries(dev)) {
    expect((await call()).status, `${route} on the dev server`).toBe(200);
    await call();
  }
  expect(warnedRoutes(), "two calls to each route on the dev server").toEqual(
    routes
  );

  for (const [route, call] of Object.entries(embed)) {
    expect((await call()).status, `${route} on the embed server`).toBe(200);
  }
  expect(warnedRoutes(), "the embed server within the hour").toEqual(routes);

  vi.setSystemTime(start + HOUR_MS - 1);
  for (const call of Object.values(embed)) await call();
  expect(warnedRoutes(), "the embed server just under an hour later").toEqual(
    routes
  );

  vi.setSystemTime(start + HOUR_MS);
  for (const call of Object.values(embed)) await call();
  expect(warnedRoutes(), "the embed server an hour later").toEqual([
    ...routes,
    ...routes,
  ]);
});
