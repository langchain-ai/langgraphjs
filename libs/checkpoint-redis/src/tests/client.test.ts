import net from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createClient } from "redis";
import { RedisSaver } from "../index.js";
import { ShallowRedisSaver } from "../shallow.js";
import { RedisStore } from "../store.js";

const DEAD_NODE = { url: "redis://127.0.0.1:1" };

let server: net.Server;
let sockets: net.Socket[];
let port: number;
let url: string;
const uncaught = vi.fn();
const warn = vi.fn();

const listen = () =>
  new Promise<void>((resolve) => {
    server.listen(port, "127.0.0.1", resolve);
  });

// A server that answers OK to every command, and that owns every cluster slot.
beforeEach(async () => {
  sockets = [];
  server = net.createServer((socket) => {
    sockets.push(socket);
    socket.on("data", (data) => {
      // A command is an array of strings: "*1\r\n$4\r\nQUIT\r\n"
      for (const command of data.toString().split(/^\*\d+\r\n/m).slice(1)) {
        socket.write(
          command.includes("SLOTS")
            ? `*1\r\n*3\r\n:0\r\n:16383\r\n*3\r\n+127.0.0.1\r\n:${port}\r\n+id\r\n`
            : "+OK\r\n"
        );
      }
    });
  });
  port = 0;
  await listen();
  ({ port } = server.address() as net.AddressInfo);
  url = `redis://127.0.0.1:${port}`;
  uncaught.mockReset();
  process.on("uncaughtException", uncaught);
  process.on("unhandledRejection", uncaught);
  warn.mockReset();
  vi.spyOn(console, "warn").mockImplementation(warn);
});

afterEach(() => {
  process.off("uncaughtException", uncaught);
  process.off("unhandledRejection", uncaught);
  vi.restoreAllMocks();
  vi.useRealTimers();
  server.close();
});

const eventually = (check: () => void) =>
  vi.waitFor(check, { timeout: 4_000 });

/** Checks that a client emitted an error, whether somebody listened or not. */
const expectError = () =>
  expect([...warn.mock.calls, ...uncaught.mock.calls]).not.toEqual([]);

describe.each([
  {
    name: "RedisSaver.fromUrl",
    open: async () => {
      const saver = await RedisSaver.fromUrl(url);
      return () => saver.end();
    },
  },
  {
    name: "ShallowRedisSaver.fromUrl",
    open: async () => {
      const saver = await ShallowRedisSaver.fromUrl(url);
      return () => saver.end();
    },
  },
  {
    name: "RedisStore.fromConnString",
    open: async () => {
      const store = await RedisStore.fromConnString(url);
      return () => store.close();
    },
  },
])("$name", ({ open }) => {
  it("reconnects when Redis closes the connection", async () => {
    const close = await open();
    sockets[0].end();
    await eventually(expectError);
    expect(uncaught).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      "Redis connection error:",
      "Socket closed unexpectedly"
    );
    await eventually(() => expect(sockets).toHaveLength(2));
    await close();
  });

  it("rejects when Redis can't be reached, instead of trying forever", async () => {
    server.close();
    await expect(open()).rejects.toThrow("ECONNREFUSED");
  });
});

describe.each([
  {
    name: "RedisSaver.fromCluster",
    open: async (rootNodes: { url: string }[]) => {
      const saver = await RedisSaver.fromCluster(rootNodes);
      return () => saver.end();
    },
  },
  {
    name: "RedisStore.fromCluster",
    open: async (rootNodes: { url: string }[]) => {
      const store = await RedisStore.fromCluster(rootNodes);
      return () => store.close();
    },
  },
])("$name", ({ open }) => {
  it("reconnects after all the nodes were down", async () => {
    const close = await open([{ url }]);
    server.close();
    for (const socket of sockets.splice(0)) socket.destroy();
    // The client looks for its nodes again 5 s after it lost one.
    vi.useFakeTimers({ toFake: ["Date"] });
    await eventually(() => {
      vi.setSystemTime(Date.now() + 5_000);
      expectError();
    });
    expect(uncaught).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      "Redis connection error:",
      `connect ECONNREFUSED 127.0.0.1:${port}`
    );
    await listen();
    await eventually(() => expect(sockets).not.toEqual([]));
    await close();
  });

  it("opens when the first root node is down", async () => {
    // The client starts at a random root node.
    vi.spyOn(Math, "random").mockReturnValue(0);
    const close = await open([DEAD_NODE, { url }]);
    await close();
  });

  it("rejects when all the root nodes are down", async () => {
    await expect(open([DEAD_NODE])).rejects.toThrow();
  });
});

it("reports the code of an error that has no message", async () => {
  const saver = await RedisSaver.fromUrl(url);
  // Node emits this when `localhost` has two addresses and both refuse.
  const error = Object.assign(new AggregateError([]), { code: "ECONNREFUSED" });
  saver["client"].emit("error", error);
  expect(warn).toHaveBeenCalledWith("Redis connection error:", "ECONNREFUSED");
  await saver.end();
});

it("a client given to a constructor gets no listener", () => {
  const client = createClient();
  new RedisSaver(client);
  new ShallowRedisSaver(client);
  new RedisStore(client);
  expect(client.listenerCount("error")).toBe(0);
});
