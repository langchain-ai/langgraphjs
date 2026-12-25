import net from "node:net";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import pg from "pg";
import { PostgresSaver } from "../index.js";
import { PostgresStore } from "../store/index.js";

/** A message of the Postgres protocol: type, length, body. */
const message = (type: string, body = "") => {
  const length = Buffer.alloc(4);
  length.writeInt32BE(4 + body.length);
  return Buffer.concat([Buffer.from(type), length, Buffer.from(body)]);
};
const READY = message("Z", "I");
const LOGGED_IN = Buffer.concat([message("R", "\0\0\0\0"), READY]);
const NO_ROWS = Buffer.concat([
  message("1"),
  message("2"),
  message("n"),
  message("C", "SELECT 0\0"),
  READY,
]);
const SHUTTING_DOWN = message("E", "SFATAL\0C57P01\0Mterminating\0\0");

let server: net.Server;
let sockets: net.Socket[];
let onLogin: (socket: net.Socket) => void;
let onQuery: (socket: net.Socket) => void;
let connectionString: string;
const uncaught = vi.fn();

// A server that accepts every login, and answers every query with no rows.
beforeEach(async () => {
  sockets = [];
  onLogin = (socket) => socket.write(LOGGED_IN);
  onQuery = (socket) => socket.write(NO_ROWS);
  server = net.createServer((socket) => {
    sockets.push(socket);
    // Only the first message, the login, comes without a type.
    let received = Buffer.from("L");
    socket.on("data", (data: Buffer) => {
      received = Buffer.concat([received, data]);
      while (received.length > 4) {
        const length = received.readInt32BE(1);
        if (received.length <= length) break;
        const type = received.toString("latin1", 0, 1);
        received = received.subarray(length + 1);
        if (type === "L") onLogin(socket);
        // A query ends with a simple query or a sync message.
        if (type === "Q" || type === "S") onQuery(socket);
      }
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address() as net.AddressInfo;
  connectionString = `postgresql://user@127.0.0.1:${port}/db`;
  uncaught.mockReset();
  process.on("uncaughtException", uncaught);
});

afterEach(() => {
  process.off("uncaughtException", uncaught);
  vi.restoreAllMocks();
  server.close();
});

describe.each([
  {
    name: "PostgresSaver.fromConnString",
    open: () => {
      const saver = PostgresSaver.fromConnString(connectionString);
      onTestFinished(() => saver.end());
      return () => saver.deleteThread("1");
    },
  },
  {
    name: "PostgresStore",
    open: () => {
      const store = PostgresStore.fromConnString(connectionString, {
        ensureTables: false,
      });
      onTestFinished(() => store.stop());
      return () => store.get(["a"], "b");
    },
  },
])("$name, when the server closes a connection", ({ open }) => {
  it("replaces one that was idle", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const run = open();
    await run();
    sockets[0].end();
    await vi.waitFor(() => {
      expect(warn.mock.calls.length + uncaught.mock.calls.length).toBe(1);
    });
    expect(uncaught).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      "Lost an idle Postgres connection:",
      "Connection terminated unexpectedly"
    );
    await run();
    expect(sockets).toHaveLength(2);
  });

  it("rejects the operation that was using it", async () => {
    onQuery = (socket) => socket.end();
    await expect(open()()).rejects.toThrow();
    expect(uncaught).not.toHaveBeenCalled();
  });

  it("rejects the operation that had just opened it", async () => {
    onLogin = (socket) =>
      socket.write(Buffer.concat([LOGGED_IN, SHUTTING_DOWN]));
    await expect(open()()).rejects.toThrow();
    expect(uncaught).not.toHaveBeenCalled();
  });
});

it("new PostgresSaver leaves the errors of the pool to its owner", () => {
  const pool = new pg.Pool();
  new PostgresSaver(pool);
  expect(pool.eventNames()).toEqual([]);
});
